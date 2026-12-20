//! Docker and Podman compat API. Never unpack an engine-supplied tar on the
//! host. Finish reading a copy before PUT: engines may lock during GET.
use super::*;
use reqwest::blocking::{RequestBuilder, Response as EngineResponse};
use std::hash::{DefaultHasher, Hash, Hasher};
use tar::{Archive, Builder, Entry, EntryType, Header};

struct Cancellable<R>(R, std::sync::Weak<()>);
impl<R: Read> Read for Cancellable<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.1.strong_count() == 0 {
            return Err(io::Error::other("Listing cancelled"));
        }
        self.0.read(buf)
    }
}

fn metadata<R: Read>(item: &Entry<'_, R>) -> ApiResult<Metadata> {
    let h = item.header();
    let kind = match h.entry_type() {
        EntryType::Directory => "dir",
        EntryType::Regular => "file",
        EntryType::Symlink => "symlink",
        _ => "other",
    };
    Ok(Metadata {
        kind,
        size: item.size(),
        mode: h.mode().map_err(io_error)? & 0o7777,
        modified_ms: (h.mtime().unwrap_or_default() as i64).saturating_mul(1000),
        uid: h.uid().unwrap_or_default(),
        gid: h.gid().unwrap_or_default(),
        link: item
            .link_name()
            .map_err(io_error)?
            .map(|s| s.to_string_lossy().into_owned()),
    })
}

// A directory archive is rooted at the requested basename (or "." for /).
fn relative<R: Read>(item: &Entry<'_, R>, src: &Path) -> ApiResult<PathBuf> {
    let name = item.path().map_err(io_error)?;
    let mut clean = PathBuf::new();
    for part in name.components() {
        match part {
            // Docker rebases "." to an empty name for the root listing.
            // Accept the leading slash only there, never in copies.
            Component::RootDir if src == Path::new("/") => (),
            Component::CurDir => (),
            Component::Normal(n) => clean.push(n),
            _ => return Err(ApiErr::bad("Unsafe container archive path")),
        }
    }
    if src == Path::new("/") {
        return Ok(clean);
    }
    clean
        .strip_prefix(basename(src)?)
        .map(Path::to_owned)
        .map_err(|_| ApiErr::bad("Unexpected container archive root"))
}

fn list<R: Read>(reader: R, p: &Path) -> ApiResult<Vec<FileEntry>> {
    let mut entries = Vec::new();
    let mut archive = Archive::new(reader);
    for item in archive.entries().map_err(io_error)? {
        let item = item.map_err(io_error)?;
        let rel = relative(&item, p)?;
        match rel.components().count() {
            0 if !item.header().entry_type().is_dir() => {
                return Err(ApiErr::bad("Not a directory"))
            }
            1 if rel.to_str().is_some() => entries.push(metadata(&item)?.entry(&p.join(rel))?),
            _ => (),
        }
    }
    Ok(entries)
}

fn header(dir: bool, mode: u32, size: u64) -> Header {
    let mut h = Header::new_gnu();
    h.set_entry_type(if dir {
        EntryType::Directory
    } else {
        EntryType::Regular
    });
    h.set_mode(mode & 0o777);
    h.set_size(size);
    h.set_mtime(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
    );
    h
}

fn repack<R: Read, W: Write>(
    input: R,
    out: &mut Builder<W>,
    src: &Path,
    name: &str,
) -> ApiResult<()> {
    let mut archive = Archive::new(input);
    let mut seen = false;
    for item in archive.entries().map_err(io_error)? {
        let mut item = item.map_err(io_error)?;
        let rel = relative(&item, src)?;
        let meta = metadata(&item)?;
        if !matches!(meta.kind, "dir" | "file") {
            return Err(ApiErr::bad("Cannot copy links or special files"));
        }
        let mut h = header(meta.kind == "dir", meta.mode, meta.size);
        h.set_mtime(item.header().mtime().unwrap_or_default());
        let target = if rel.as_os_str().is_empty() {
            PathBuf::from(name)
        } else {
            Path::new(name).join(rel)
        };
        out.append_data(&mut h, target, &mut item)
            .map_err(io_error)?;
        seen = true;
    }
    if !seen {
        return Err(ApiErr::bad("Empty container archive"));
    }
    Ok(())
}

impl Container {
    fn request(&self, method: reqwest::Method, p: &Path) -> RequestBuilder {
        self.client
            .request(method, format!("{}/archive", self.url))
            .query(&[("path", path_to_string(p))])
    }

    fn get(&self, p: &Path) -> ApiResult<EngineResponse> {
        checked(
            self.request(reqwest::Method::GET, p)
                .send()
                .map_err(runtime_error)?,
        )
    }

    pub(super) fn archive_list(
        &self,
        p: &Path,
        alive: std::sync::Weak<()>,
    ) -> ApiResult<Vec<FileEntry>> {
        list(io::BufReader::new(Cancellable(self.get(p)?, alive)), p)
    }

    pub(super) fn archive_read(&self, p: &Path) -> ApiResult<(FileEntry, Option<Reader>)> {
        let mut archive = Archive::new(self.get(p)?);
        let entry = {
            let mut items = archive.entries().map_err(io_error)?;
            let item = items
                .next()
                .ok_or_else(|| ApiErr::not_found("Missing file"))?
                .map_err(io_error)?;
            if !relative(&item, p)?.as_os_str().is_empty() {
                return Err(ApiErr::bad("Unexpected archive entry"));
            }
            metadata(&item)?.entry(p)?
        };
        // entries() leaves the underlying stream at the first payload.
        let reader = if entry.kind == "file" {
            Some(Box::new(archive.into_inner().take(entry.size)) as Reader)
        } else {
            None
        };
        Ok((entry, reader))
    }

    fn exists(&self, p: &Path) -> ApiResult<bool> {
        let res = self
            .request(reqwest::Method::HEAD, p)
            .send()
            .map_err(runtime_error)?;
        if res.status() == 404 {
            return Ok(false);
        }
        checked(res)?;
        Ok(true)
    }

    pub(super) fn available(&self, dir: &Path, name: &str, is_dir: bool) -> ApiResult<PathBuf> {
        self.check_write(dir)?;
        let (stem, suffix) = match name.rfind('.') {
            Some(i) if i > 0 && !is_dir => name.split_at(i),
            _ => (name, ""),
        };
        for i in 1..=1000 {
            let p = if i == 1 {
                dir.join(name)
            } else {
                dir.join(format!("{stem} ({i}){suffix}"))
            };
            if !self.exists(&p)? {
                return Ok(p);
            }
        }
        Err(ApiErr("Too many name collisions".into(), 409))
    }

    fn put(&self, dst: &Path, archive: Builder<File>) -> ApiResult<()> {
        let dir = dst
            .parent()
            .ok_or_else(|| ApiErr::bad("Invalid destination"))?;
        self.check_write(dir)?;
        let mut file = archive.into_inner().map_err(io_error)?;
        file.rewind().map_err(io_error)?;
        // The archive API has no exclusive-create flag. Serialize the final
        // HEAD/PUT pair for concurrent DSD uploads to the same destination.
        static WRITES: [Mutex<()>; 64] = [const { Mutex::new(()) }; 64];
        let mut hash = DefaultHasher::new();
        (&self.url, dst).hash(&mut hash);
        let _guard = WRITES[hash.finish() as usize % WRITES.len()]
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if self.exists(dst)? {
            return Err(ApiErr("Destination already exists".into(), 409));
        }
        checked(
            self.request(reqwest::Method::PUT, dir)
                .query(&[("noOverwriteDirNonDir", "true")])
                .header("Content-Type", "application/x-tar")
                .body(file)
                .send()
                .map_err(runtime_error)?,
        )?;
        Ok(())
    }

    pub(super) fn create_dir(&self, dst: &Path) -> ApiResult<()> {
        let mut out = Builder::new(tempfile::tempfile().map_err(io_error)?);
        out.append_data(&mut header(true, 0o755, 0), basename(dst)?, io::empty())
            .map_err(io_error)?;
        self.put(dst, out)
    }

    pub(super) fn upload(
        &self,
        dst: &Path,
        mut input: impl Read,
        expected: Option<u64>,
    ) -> ApiResult<()> {
        let mut out = Builder::new(tempfile::tempfile().map_err(io_error)?);
        let mut h = header(false, 0o644, 0);
        let mut writer = out
            .append_writer(&mut h, basename(dst)?)
            .map_err(io_error)?;
        let n = io::copy(
            &mut input.by_ref().take(max_upload_bytes().saturating_add(1)),
            &mut writer,
        )
        .map_err(io_error)?;
        if n > max_upload_bytes() {
            return Err(ApiErr("File too large".into(), 413));
        }
        if expected.is_some_and(|size| size != n) {
            return Err(ApiErr::bad("Upload size mismatch"));
        }
        writer.finish().map_err(io_error)?;
        self.put(dst, out)
    }

    pub(super) fn copy(&self, src: &Path, dst: &Path) -> ApiResult<()> {
        let mut out = Builder::new(tempfile::tempfile().map_err(io_error)?);
        repack(self.get(src)?, &mut out, src, basename(dst)?)?;
        self.put(dst, out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn docker_root_listing_handles_absolute_member_names() {
        let mut tar = Builder::new(Vec::new());
        for name in ["/", "/etc/", "/etc/subdir/"] {
            let mut h = header(true, 0o755, 0);
            h.as_mut_bytes()[..name.len()].copy_from_slice(name.as_bytes());
            h.set_cksum();
            tar.append(&h, io::empty()).unwrap();
        }
        let bytes = tar.into_inner().unwrap();
        let entries = list(bytes.as_slice(), Path::new("/")).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].path, "/etc");
    }

    #[test]
    fn listing_and_copy_are_relative_to_the_requested_directory() {
        let mut tar = Builder::new(Vec::new());
        for p in ["etc", "etc/conf"] {
            tar.append_data(&mut header(true, 0o755, 0), p, io::empty())
                .unwrap();
        }
        tar.append_data(&mut header(false, 0o644, 2), "etc/conf/x", "ok".as_bytes())
            .unwrap();
        let bytes = tar.into_inner().unwrap();
        let src = Path::new("/etc");
        let entries = list(bytes.as_slice(), src).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].path, "/etc/conf");
        let mut copy = Builder::new(Vec::new());
        repack(bytes.as_slice(), &mut copy, src, "etc (2)").unwrap();
        let copy = copy.into_inner().unwrap();
        let mut archive = Archive::new(copy.as_slice());
        let file = archive.entries().unwrap().nth(2).unwrap().unwrap();
        assert_eq!(&*file.path().unwrap(), Path::new("etc (2)/conf/x"));
        assert_eq!(io::read_to_string(file).unwrap(), "ok");
    }

    #[test]
    fn reject_unsafe_names_and_link_copies() {
        for p in [
            "relative",
            "/../etc",
            "/var/../../root",
            "/proc/1/root",
            "/dev/null",
            "/sys/kernel",
        ] {
            assert!(path(p).is_err());
        }
        for name in ["../bad", "/abs", "other/item", "etc/link"] {
            let mut h = header(false, 0o644, 0);
            h.set_entry_type(EntryType::Symlink);
            h.set_link_name("/outside").unwrap();
            h.as_mut_bytes()[..name.len()].copy_from_slice(name.as_bytes());
            h.set_cksum();
            let mut tar = Builder::new(Vec::new());
            tar.append(&h, io::empty()).unwrap();
            let bytes = tar.into_inner().unwrap();
            let mut out = Builder::new(Vec::new());
            assert!(repack(bytes.as_slice(), &mut out, Path::new("/etc"), "copy").is_err());
        }
    }
}
