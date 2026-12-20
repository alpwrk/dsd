//! Container workspaces are scoped to one runtime and immutable container ID.
//! Never resolve a container path using the host account file handlers.
use super::*;
use crate::collectors::containers::resolve_runtime;
use axum::{
    routing::{get, post},
    Router,
};
use reqwest::blocking::Client;
use serde_json::Value;
use std::{fs::File, io, sync::Arc, time::Duration};

mod archive;
mod local;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/list", get(list))
        .route("/preview", get(preview))
        .route("/raw", get(raw))
        .route("/upload", post(upload))
        .route("/mkdir", post(mkdir))
        .route("/copy", post(copy))
        .route("/move", post(move_items))
        .route("/rename", post(rename))
        .route("/delete", post(delete))
}

type Target = (String, String);

#[derive(Deserialize)]
struct Inspect {
    #[serde(rename = "Id", alias = "ID")]
    id: String,
    #[serde(rename = "State")]
    state: Process,
    #[serde(rename = "Mounts", default)]
    mounts: Option<Vec<Mount>>,
    #[serde(rename = "HostConfig", default)]
    host: Option<Host>,
}
#[derive(Deserialize)]
struct Process {
    #[serde(rename = "Running")]
    running: bool,
    #[serde(rename = "Pid", default)]
    pid: u32,
}
#[derive(Deserialize, Default)]
struct Host {
    #[serde(rename = "ReadonlyRootfs", default)]
    read_only: bool,
}
#[derive(Deserialize, Serialize)]
struct Mount {
    #[serde(rename(deserialize = "Destination"))]
    path: String,
    #[serde(rename(deserialize = "Type"), default)]
    kind: String,
    #[serde(rename(deserialize = "RW"), default)]
    writable: bool,
}

struct Container {
    client: Client,
    url: String,
    root: Option<File>,
    running: bool,
    mounts: Vec<Mount>,
    read_only: bool,
}

fn runtime_error(e: reqwest::Error) -> ApiErr {
    ApiErr(format!("Container runtime: {}", e.without_url()), 502)
}

fn checked(res: reqwest::blocking::Response) -> ApiResult<reqwest::blocking::Response> {
    if res.status().is_success() {
        return Ok(res);
    }
    let status = res.status().as_u16();
    let msg = serde_json::from_reader::<_, Value>(res.take(8192))
        .ok()
        .and_then(|v| v["message"].as_str().map(String::from))
        .unwrap_or_else(|| format!("Container runtime returned HTTP {status}"));
    Err(ApiErr(
        msg,
        if matches!(status, 400 | 403 | 404 | 409 | 413) {
            status
        } else {
            502
        },
    ))
}

fn path(raw: &str) -> ApiResult<PathBuf> {
    let p = Path::new(raw);
    if !p.is_absolute() || raw.contains('\0') || p.components().any(|c| c == Component::ParentDir) {
        return Err(ApiErr::bad(
            "Expected an absolute container path without '..'",
        ));
    }
    let p: PathBuf = p.components().collect();
    if ["/proc", "/sys", "/dev"]
        .iter()
        .any(|root| p.starts_with(root))
    {
        return Err(ApiErr::bad("Virtual filesystems are unavailable"));
    }
    Ok(p)
}

fn basename(p: &Path) -> ApiResult<&str> {
    p.file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| ApiErr::bad("Invalid container entry"))
}

fn inspect(client: &Client, url: &str, id: &str) -> ApiResult<Inspect> {
    let res = checked(
        client
            .get(format!("{url}/json"))
            .send()
            .map_err(runtime_error)?,
    )?;
    let info: Inspect = res.json().map_err(runtime_error)?;
    if info.id != id {
        return Err(ApiErr::not_found("Container no longer exists"));
    }
    Ok(info)
}

impl Container {
    fn connect(socket: String, id: String) -> ApiResult<Self> {
        let client = Client::builder()
            .unix_socket(socket)
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(300))
            .build()
            .map_err(runtime_error)?;
        let url = format!("http://localhost/containers/{id}");
        let info = inspect(&client, &url, &id)?;
        let root = if info.state.running {
            local::process_root(info.state.pid, &id)
        } else {
            None
        };
        Ok(Self {
            client,
            url,
            root,
            running: info.state.running,
            mounts: info.mounts.unwrap_or_default(),
            read_only: info.host.unwrap_or_default().read_only,
        })
    }

    fn writable(&self, p: &Path) -> bool {
        self.mounts
            .iter()
            .filter(|m| p.starts_with(&m.path))
            .max_by_key(|m| m.path.len())
            .map_or(!self.read_only, |m| m.writable)
    }

    fn check_write(&self, p: &Path) -> ApiResult<()> {
        if !self.writable(p) {
            return Err(ApiErr("Read-only filesystem".into(), 403));
        }
        Ok(())
    }

    fn check_change(&self, p: &Path) -> ApiResult<&File> {
        self.check_write(p)?;
        if PROTECTED_DELETE_PATHS.contains(&p.to_string_lossy().as_ref())
            || self
                .mounts
                .iter()
                .any(|m| Path::new(&m.path).starts_with(p))
        {
            return Err(ApiErr::bad("Cannot modify a protected path or mount point"));
        }
        self.root.as_ref().ok_or_else(|| {
            ApiErr(
                "Requires a running container with local filesystem access".into(),
                409,
            )
        })
    }
}

// Blocking HTTP and tar work stays off the async executor. A dropped listing
// request also tells the tar reader to stop scanning the directory tree.
async fn run<T: Send + 'static>(
    state: &AppState,
    target: Target,
    op: impl FnOnce(Container, std::sync::Weak<()>) -> ApiResult<T> + Send + 'static,
) -> ApiResult<T> {
    let (runtime, id) = target;
    if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ApiErr::bad("Expected a full container ID"));
    }
    let rt = resolve_runtime(state, &runtime).await?;
    let guard = Arc::new(());
    let alive = Arc::downgrade(&guard);
    tokio::task::spawn_blocking(move || op(Container::connect(rt.socket, id)?, alive))
        .await
        .map_err(|e| ApiErr::internal(e.to_string()))?
}

struct Metadata {
    kind: &'static str,
    size: u64,
    modified_ms: i64,
    mode: u32,
    uid: u64,
    gid: u64,
    link: Option<String>,
}
impl Metadata {
    fn entry(self, p: &Path) -> ApiResult<FileEntry> {
        let name = basename(p)?.to_owned();
        let dir = self.kind == "dir";
        let symlink = self.kind == "symlink";
        let ext = ext_of(&name, dir);
        Ok(FileEntry {
            path: path_to_string(p),
            kind: self.kind.into(),
            size: self.size,
            size_partial: dir,
            modified_ms: self.modified_ms,
            mode: self.mode,
            perms: format_perms(self.mode, dir, symlink),
            owner: self.uid.to_string(),
            group: self.gid.to_string(),
            is_hidden: name.starts_with('.'),
            is_symlink: symlink,
            symlink_target: self.link,
            mime: mime_for_ext(&ext).into(),
            is_image: self.kind == "file" && is_image_ext(&ext),
            is_text: self.kind == "file" && is_likely_text_ext(&ext, &name),
            ext,
            name,
        })
    }
}

#[derive(Serialize)]
struct Listing {
    #[serde(flatten)]
    files: FileListResponse,
    mounts: Vec<Mount>,
    running: bool,
    can_modify: bool,
    writable: bool,
}

async fn list(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(target): AxumPath<Target>,
    Query(q): Query<ListQuery>,
) -> ApiResult<Json<Listing>> {
    state.require(&headers, "operator")?;
    let p = path(q.path.as_deref().unwrap_or("/"))?;
    let account = format!("container:{}:{}", target.0, target.1);
    run(&state, target, move |c, alive| {
        let mut entries = match &c.root {
            Some(root) => local::list(root, &p)?,
            None => c.archive_list(&p, alive)?,
        };
        if !matches!(q.show_hidden.as_deref(), Some("1" | "yes" | "true")) {
            entries.retain(|e| !e.is_hidden);
        }
        let total_count = entries.len();
        let filter = q.q.unwrap_or_default().trim().to_lowercase();
        entries.retain(|e| e.name.to_lowercase().contains(&filter));
        sort_entries(
            &mut entries,
            q.sort.as_deref().unwrap_or("name"),
            q.dir.as_deref().unwrap_or("asc"),
        );
        let mut roots = vec![FileRootShortcut {
            label: "/".into(),
            path: "/".into(),
        }];
        roots.extend(
            c.mounts
                .iter()
                .filter(|m| m.kind == "bind" || m.kind == "volume")
                .map(|m| FileRootShortcut {
                    label: format!(
                        "{} · {}{}",
                        m.path,
                        m.kind,
                        if m.writable { "" } else { " · ro" }
                    ),
                    path: m.path.clone(),
                }),
        );
        Ok(Json(Listing {
            files: FileListResponse {
                account,
                current_path: path_to_string(&p),
                parent_path: p.parent().map(path_to_string),
                home: "/".into(),
                roots,
                total_count,
                filtered_count: entries.len(),
                total_size_bytes: entries.iter().fold(0u64, |n, e| n.saturating_add(e.size)),
                max_entry_size: entries.iter().map(|e| e.size).max().unwrap_or_default(),
                entries,
            },
            running: c.running,
            can_modify: c.root.is_some(),
            writable: c.writable(&p),
            mounts: c.mounts,
        }))
    })
    .await
}

type Reader = Box<dyn Read + Send>;

impl Container {
    fn read(&self, p: &Path) -> ApiResult<(FileEntry, Option<Reader>)> {
        match &self.root {
            Some(root) => local::read(root, p),
            None => self.archive_read(p),
        }
    }
}

async fn preview(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(target): AxumPath<Target>,
    Query(q): Query<PathQuery>,
) -> ApiResult<Json<FilePreviewResponse>> {
    state.require(&headers, "operator")?;
    let p = path(&q.path)?;
    let raw_url = format!(
        "/api/containers/{}/{}/files/raw?path={}",
        url_encode_component(&target.0),
        target.1,
        url_encode_component(&q.path)
    );
    run(&state, target, move |c, _| {
        let (e, reader) = c.read(&p)?;
        let mut data = FilePreviewResponse {
            path: e.path,
            name: e.name,
            kind: e.kind,
            size: e.size,
            size_partial: e.size_partial,
            item_count: None,
            modified_ms: e.modified_ms,
            perms: e.perms,
            owner: e.owner,
            group: e.group,
            mime: e.mime,
            download_url: format!("{raw_url}&download=1"),
            raw_url,
            content: None,
            encoding: None,
            truncated: false,
        };
        if e.is_image {
            data.kind = "image".into();
        } else if let Some(reader) = reader {
            let mut buf = Vec::new();
            reader
                .take(PREVIEW_MAX_BYTES as u64 + 1)
                .read_to_end(&mut buf)
                .map_err(io_error)?;
            data.truncated = buf.len() > PREVIEW_MAX_BYTES;
            buf.truncate(PREVIEW_MAX_BYTES);
            if let Some((text, encoding)) = sniff_and_decode_text_owned(buf) {
                data.kind = "text".into();
                data.content = Some(text);
                data.encoding = Some(encoding.into());
            } else {
                data.kind = "binary".into();
            }
        } else if data.kind != "dir" {
            data.kind = "other".into();
        }
        Ok(Json(data))
    })
    .await
}

fn io_error(e: io::Error) -> ApiErr {
    io_err_to_api(e, "Container file")
}

async fn raw(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(target): AxumPath<Target>,
    Query(q): Query<PathQuery>,
) -> ApiResult<Response> {
    state.require(&headers, "operator")?;
    let p = path(&q.path)?;
    let (entry, reader) = run(&state, target, move |c, _| c.read(&p)).await?;
    let reader = reader.ok_or_else(|| ApiErr::bad("Expected a regular file"))?;
    Ok(stream_file(
        reader,
        entry.size,
        &entry.name,
        &headers,
        q.download.as_deref() == Some("1"),
        |reader, start| io::copy(&mut reader.take(start), &mut io::sink()).map(|_| ()),
    ))
}

type Updated = ApiResult<Json<Value>>;

async fn change(
    state: AppState,
    headers: HeaderMap,
    target: Target,
    action: &'static str,
    op: impl FnOnce(&Container) -> ApiResult<(PathBuf, String)> + Send + 'static,
) -> Updated {
    let actor = actor_name(&state.require(&headers, "operator")?);
    let db = state.db.clone();
    let label = format!("{}:{}", target.0, target.1);
    run(&state, target, move |c, _| {
        let (p, details) = op(&c)?;
        db.audit(&actor, action, &format!("{label} {details}"));
        Ok(Json(
            serde_json::json!({"ok":true,"path":p,"name":p.file_name().and_then(|s|s.to_str())}),
        ))
    })
    .await
}

async fn upload(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(target): AxumPath<Target>,
    Query(q): Query<UploadQuery>,
    body: Body,
) -> Updated {
    use tokio_util::io::{StreamReader, SyncIoBridge};
    let expected = parse_expected_size(&headers);
    let reader = SyncIoBridge::new(StreamReader::new(
        body.into_data_stream().map(|b| b.map_err(io::Error::other)),
    ));
    change(state, headers, target, "container-file-upload", move |c| {
        if expected.is_some_and(|n| n > max_upload_bytes()) {
            return Err(ApiErr("File too large".into(), 413));
        }
        let dir = path(&q.dir)?;
        let dst = c.available(&dir, &validate_entry_name(&q.name)?, false)?;
        c.upload(&dst, reader, expected)?;
        Ok((dst.clone(), path_to_string(&dst)))
    })
    .await
}

async fn mkdir(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(target): AxumPath<Target>,
    Json(body): Json<MkdirBody>,
) -> Updated {
    change(state, headers, target, "container-file-mkdir", move |c| {
        let dst = path(&body.path)?.join(validate_entry_name(&body.name)?);
        c.create_dir(&dst)?;
        Ok((dst.clone(), path_to_string(&dst)))
    })
    .await
}

async fn rename(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(target): AxumPath<Target>,
    Json(body): Json<RenameBody>,
) -> Updated {
    change(state, headers, target, "container-file-rename", move |c| {
        let src = path(&body.path)?;
        let root = c.check_change(&src)?;
        let dst = src.with_file_name(validate_entry_name(&body.new_name)?);
        c.check_change(&dst)?;
        local::rename(root, &src, &dst)?;
        Ok((
            dst.clone(),
            format!("{} -> {}", src.display(), dst.display()),
        ))
    })
    .await
}

fn single(paths: &[String]) -> ApiResult<PathBuf> {
    let [src] = paths else {
        return Err(ApiErr::bad("Select one container entry at a time"));
    };
    path(src)
}

async fn delete(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(target): AxumPath<Target>,
    Json(body): Json<DeleteBody>,
) -> Updated {
    change(state, headers, target, "container-file-delete", move |c| {
        let src = single(&body.paths)?;
        local::remove(c.check_change(&src)?, &src)?;
        Ok((src.clone(), path_to_string(&src)))
    })
    .await
}

async fn copy(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(target): AxumPath<Target>,
    Json(body): Json<MoveCopyBody>,
) -> Updated {
    change(state, headers, target, "container-file-copy", move |c| {
        transfer(c, body, true)
    })
    .await
}

async fn move_items(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(target): AxumPath<Target>,
    Json(body): Json<MoveCopyBody>,
) -> Updated {
    change(state, headers, target, "container-file-move", move |c| {
        transfer(c, body, false)
    })
    .await
}

fn transfer(c: &Container, body: MoveCopyBody, copy: bool) -> ApiResult<(PathBuf, String)> {
    let src = single(&body.paths)?;
    let dir = path(&body.destination)?;
    if dir.starts_with(&src) {
        return Err(ApiErr::bad("Cannot transfer into the source"));
    }
    if !copy {
        c.check_change(&src)?;
    }
    let (entry, reader) = c.read(&src)?;
    drop(reader);
    let dst = c.available(&dir, basename(&src)?, entry.kind == "dir")?;
    if copy {
        c.copy(&src, &dst)?;
    } else {
        let root = c.check_change(&src)?;
        c.check_change(&dst)?;
        local::rename(root, &src, &dst)?;
    }
    Ok((
        dst.clone(),
        format!("{} -> {}", src.display(), dst.display()),
    ))
}
