//! Exercise the real HTTP client, routes, auth and archive streaming without a daemon.
use super::*;
use axum::{
    body::Bytes,
    extract::Query,
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use serde_json::json;
use std::{collections::HashMap, io::Read, sync::Mutex};

fn tar_bytes(items: &[(&str, &str)]) -> Vec<u8> {
    let mut tar = tar::Builder::new(Vec::new());
    for (name, data) in items {
        let mut h = tar::Header::new_gnu();
        h.set_mode(0o644);
        h.set_size(data.len() as u64);
        h.set_entry_type(if name.ends_with('/') {
            tar::EntryType::Directory
        } else {
            tar::EntryType::Regular
        });
        tar.append_data(&mut h, name, data.as_bytes()).unwrap();
    }
    tar.into_inner().unwrap()
}

async fn archive(Query(q): Query<HashMap<String, String>>) -> Response {
    match q["path"].as_str() {
        "/" => tar_bytes(&[
            ("./", ""),
            ("./data/", ""),
            ("./data/hello.txt", "hello"),
            ("./.hidden", "secret"),
        ])
        .into_response(),
        "/data/hello.txt" => tar_bytes(&[("hello.txt", "hello")]).into_response(),
        _ => HttpStatus::NOT_FOUND.into_response(),
    }
}

#[tokio::test]
async fn stopped_container_roundtrip() {
    let (app, state) = fresh_app();
    let (_, viewer, operator) = setup_users(&app).await;
    let id = "d".repeat(64);
    let base = format!("/api/containers/podman-user-123/{id}/files");
    let list = format!("{base}/list?path=/");
    assert_eq!(
        call(&app, "GET", &list, None, None).await.0,
        HttpStatus::UNAUTHORIZED
    );
    assert_eq!(
        call(&app, "GET", &list, Some(&viewer), None).await.0,
        HttpStatus::FORBIDDEN
    );
    let dir = tempfile::tempdir().unwrap();
    let socket = dir.path().join("test.sock");
    let listener = tokio::net::UnixListener::bind(&socket).unwrap();
    let uploaded = Arc::new(Mutex::new(Vec::new()));
    let writes = uploaded.clone();
    let info = json!({"Id":id,"State":{"Running":false,"Pid":0},
        "Mounts":[{"Destination":"/config","Type":"bind","RW":false}]});
    let engine = Router::new()
        .route(
            &format!("/containers/{id}/json"),
            get(async move || Json(info)),
        )
        .route(
            &format!("/containers/{id}/archive"),
            get(archive).put(
                async move |Query(q): Query<HashMap<String, String>>, body: Bytes| {
                    let mut tar = tar::Archive::new(body.as_ref());
                    let mut items = tar.entries().unwrap();
                    let mut item = items.next().unwrap().unwrap();
                    let path = std::path::Path::new(&q["path"]).join(item.path().unwrap());
                    let mut bytes = Vec::new();
                    item.read_to_end(&mut bytes).unwrap();
                    writes.lock().unwrap().push((path, bytes));
                    HttpStatus::OK
                },
            ),
        );
    let engine = engine.layer(axum::extract::DefaultBodyLimit::max(4 * 1024 * 1024));
    let server = tokio::spawn(async move { axum::serve(listener, engine).await.unwrap() });
    state
        .runtimes_cache
        .lock()
        .await
        .push(crate::models::RuntimeInfo {
            id: "podman-user-123".into(),
            engine: "podman".into(),
            scope: "rootless".into(),
            owner: "test".into(),
            uid: Some(123),
            socket: socket.to_string_lossy().into(),
            available: true,
            version: None,
            error: None,
        });
    let cookie = Some(operator.as_str());
    let (status, _, data) = call(&app, "GET", &list, cookie, None).await;
    assert_eq!(status, HttpStatus::OK, "{data}");
    assert_eq!(data["entries"].as_array().unwrap().len(), 1);
    assert_eq!(data["entries"][0]["path"], "/data");
    assert_eq!(data["can_modify"], false);
    assert_eq!(data["mounts"][0]["writable"], false);
    let (_, _, preview) = call(
        &app,
        "GET",
        &format!("{base}/preview?path=/data/hello.txt"),
        cookie,
        None,
    )
    .await;
    assert_eq!(preview["content"], "hello", "{preview}");
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(preview["raw_url"].as_str().unwrap())
                .header("cookie", &operator)
                .header("Range", "bytes=1-3")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), HttpStatus::PARTIAL_CONTENT);
    assert_eq!(
        axum::body::to_bytes(res.into_body(), 1024).await.unwrap(),
        "ell"
    );
    for (action, body, expected) in [
        ("delete", json!({"paths":["/data/hello.txt"]}), 409),
        (
            "rename",
            json!({"path":"/data/hello.txt","new_name":"renamed"}),
            409,
        ),
        (
            "move",
            json!({"paths":["/data/hello.txt"],"destination":"/"}),
            409,
        ),
        ("mkdir", json!({"path":"/config","name":"blocked"}), 403),
        ("mkdir", json!({"path":"/data","name":"../outside"}), 400),
        ("mkdir", json!({"path":"/","name":"new"}), 200),
        (
            "copy",
            json!({"paths":["/data/hello.txt"],"destination":"/data"}),
            200,
        ),
    ] {
        let (status, _, result) = call(
            &app,
            "POST",
            &format!("{base}/{action}"),
            cookie,
            Some(body),
        )
        .await;
        assert_eq!(status.as_u16(), expected, "{action}: {result}");
    }
    let bytes = vec![42u8; 3 * 1024 * 1024];
    let res = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("{base}/upload?dir=/data&name=big.bin"))
                .header("cookie", &operator)
                .header("X-DSD-File-Size", bytes.len())
                .body(Body::from(bytes.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), HttpStatus::OK);
    let saved = uploaded.lock().unwrap();
    assert_eq!(saved.len(), 3);
    assert_eq!(saved[0].0.to_str(), Some("/new"));
    assert_eq!(saved[1].0.to_str(), Some("/data/hello (2).txt"));
    assert_eq!(saved[1].1, b"hello");
    assert_eq!(saved[2].0.to_str(), Some("/data/big.bin"));
    assert!(saved[2].1 == bytes);
    server.abort();
}
