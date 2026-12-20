//! Fast path when DSD shares the engine's PID namespace. Never concatenate
//! untrusted container paths with /proc/PID/root.
use super::*;
use rustix::fs::{self, AtFlags, Mode, OFlags, RenameFlags, ResolveFlags};
use std::os::fd::AsRawFd;

pub(super) fn process_root(pid: u32, id: &str) -> Option<File> {
    if pid <= 1 {
        return None;
    }
    // Pin the proc directory across the identity check and the root lookup.
    // In a different PID namespace the same numeric PID can be unrelated.
    let proc = File::open(format!("/proc/{pid}")).ok()?;
    let cgroup = fs::openat(
        &proc,
        "cgroup",
        OFlags::RDONLY | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .ok()?;
    if !io::read_to_string(File::from(cgroup)).ok()?.contains(id) {
        return None;
    }
    let root = fs::openat(
        &proc,
        "root",
        OFlags::PATH | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .ok()?;
    let root = File::from(root);
    directory(&root, Path::new("/")).ok()?;
    Some(root)
}

fn error(e: rustix::io::Errno) -> ApiErr {
    io_error(e.into())
}

fn open(root: &File, p: &Path, flags: OFlags) -> ApiResult<File> {
    fs::openat2(
        root,
        p,
        flags | OFlags::CLOEXEC,
        Mode::empty(),
        ResolveFlags::IN_ROOT | ResolveFlags::NO_MAGICLINKS | ResolveFlags::NO_SYMLINKS,
    )
    .map(File::from)
    .map_err(error)
}

fn directory(root: &File, p: &Path) -> ApiResult<File> {
    open(root, p, OFlags::RDONLY | OFlags::DIRECTORY)
}

fn metadata(file: &File, p: &Path) -> ApiResult<FileEntry> {
    let md = file.metadata().map_err(io_error)?;
    let link = if md.is_symlink() {
        fs::readlinkat(file, "", Vec::new())
            .ok()
            .map(|s| s.to_string_lossy().into_owned())
    } else {
        None
    };
    Metadata {
        kind: if md.is_file() {
            "file"
        } else if md.is_dir() {
            "dir"
        } else if md.is_symlink() {
            "symlink"
        } else {
            "other"
        },
        size: if md.is_file() { md.len() } else { 0 },
        modified_ms: modified_ms_of(&md),
        mode: md.mode() & 0o7777,
        uid: md.uid().into(),
        gid: md.gid().into(),
        link,
    }
    .entry(p)
}

pub(super) fn list(root: &File, p: &Path) -> ApiResult<Vec<FileEntry>> {
    let dir = directory(root, p)?;
    let mut entries = Vec::new();
    for item in fs::Dir::read_from(&dir).map_err(error)? {
        let item = item.map_err(error)?;
        let Ok(name) = item.file_name().to_str() else {
            continue;
        };
        if name == "." || name == ".." {
            continue;
        }
        let file = match open(&dir, Path::new(name), OFlags::PATH | OFlags::NOFOLLOW) {
            Ok(f) => f,
            Err(ApiErr(_, 404)) => continue,
            Err(e) => return Err(e),
        };
        entries.push(metadata(&file, &p.join(name))?);
    }
    Ok(entries)
}

pub(super) fn read(root: &File, p: &Path) -> ApiResult<(FileEntry, Option<Reader>)> {
    let file = open(root, p, OFlags::PATH | OFlags::NOFOLLOW)?;
    let entry = metadata(&file, p)?;
    // Reopen only the pinned regular file, never devices, FIFOs or links.
    let reader = if entry.kind == "file" {
        let file = File::open(format!("/proc/self/fd/{}", file.as_raw_fd())).map_err(io_error)?;
        Some(Box::new(file) as Reader)
    } else {
        None
    };
    Ok((entry, reader))
}

pub(super) fn rename(root: &File, src: &Path, dst: &Path) -> ApiResult<()> {
    let from = directory(
        root,
        src.parent()
            .ok_or_else(|| ApiErr::bad("Cannot move root"))?,
    )?;
    let to = directory(
        root,
        dst.parent()
            .ok_or_else(|| ApiErr::bad("Invalid destination"))?,
    )?;
    fs::renameat_with(
        from,
        basename(src)?,
        to,
        basename(dst)?,
        RenameFlags::NOREPLACE,
    )
    .map_err(|e| if e == rustix::io::Errno::XDEV {
        ApiErr::bad("Cannot move across mounts. Copy the item and verify it before deleting the original.")
    } else { error(e) })
}

pub(super) fn remove(root: &File, p: &Path) -> ApiResult<()> {
    let dir = directory(
        root,
        p.parent()
            .ok_or_else(|| ApiErr::bad("Cannot remove root"))?,
    )?;
    remove_at(&dir, basename(p)?, 0)
}

fn remove_at(parent: &File, name: &str, depth: usize) -> ApiResult<()> {
    if depth > 128 {
        return Err(ApiErr::bad("Directory tree too deep"));
    }
    let dir = fs::openat2(
        parent,
        name,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
        ResolveFlags::BENEATH | ResolveFlags::NO_SYMLINKS | ResolveFlags::NO_XDEV,
    );
    match dir {
        Ok(fd) => {
            let fd = File::from(fd);
            for item in fs::Dir::read_from(&fd).map_err(error)? {
                let item = item.map_err(error)?;
                let child = item
                    .file_name()
                    .to_str()
                    .map_err(|_| ApiErr::bad("Invalid filename"))?;
                if child != "." && child != ".." {
                    remove_at(&fd, child, depth + 1)?;
                }
            }
            fs::unlinkat(parent, name, AtFlags::REMOVEDIR).map_err(error)
        }
        Err(rustix::io::Errno::NOTDIR | rustix::io::Errno::LOOP) => {
            fs::unlinkat(parent, name, AtFlags::empty()).map_err(error)
        }
        Err(e) => Err(error(e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn confined_listing_and_changes() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().join("root");
        fs::create_dir_all(base.join("data/sub")).unwrap();
        fs::write(tmp.path().join("outside"), b"private").unwrap();
        fs::write(base.join("data/file"), b"content").unwrap();
        symlink(tmp.path(), base.join("data/sub/link")).unwrap();
        let root = File::open(&base).unwrap();
        assert_eq!(list(&root, Path::new("/data")).unwrap().len(), 2);
        let link = Path::new("/data/sub/link");
        assert!(list(&root, link).is_err());
        assert!(read(&root, &link.join("outside")).is_err());
        assert!(read(&root, link).unwrap().1.is_none());
        let target = Path::new("/data/sub/moved");
        rename(&root, Path::new("/data/file"), target).unwrap();
        assert!(rename(&root, link, target).is_err());
        let file = read(&root, target).unwrap().1.unwrap();
        assert_eq!(io::read_to_string(file).unwrap(), "content");
        remove(&root, Path::new("/data")).unwrap();
        assert!(!base.join("data").exists());
        assert!(tmp.path().join("outside").exists());
        assert!(process_root(std::process::id(), &"a".repeat(64)).is_none());
    }
}
