//! Sending requests that only read, so that a dead connection costs seconds.

use reqwest::{RequestBuilder, Response};
use std::time::Duration;

/// Jira and Tempo answer reads in well under a second or two.
const READ_TIMEOUT: Duration = Duration::from_secs(15);

/// Sends a read-only request with a time limit, and once more when the first
/// try got no answer. Never use it for writes: one that timed out may still
/// have gone through, and repeating it would log the time twice.
pub async fn send_read(request: RequestBuilder) -> reqwest::Result<Response> {
    send_read_within(request, READ_TIMEOUT).await
}

async fn send_read_within(request: RequestBuilder, limit: Duration) -> reqwest::Result<Response> {
    let request = request.timeout(limit);
    let again = request.try_clone();
    match (request.send().await, again) {
        (Err(e), Some(again)) if e.is_timeout() || e.is_connect() => {
            crate::logger::info("http", "no answer, trying once more", None);
            again.send().await
        }
        (result, _) => result,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    /// A server that swallows the first `silent` connections and answers the rest.
    fn server(silent: usize) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            let mut held = Vec::new();
            for (i, stream) in listener.incoming().enumerate() {
                let mut stream = stream.unwrap();
                if i >= silent {
                    let _ = stream.read(&mut [0; 1024]);
                    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
                }
                held.push(stream);
            }
        });
        url
    }

    #[tokio::test]
    async fn a_silent_connection_is_given_up_and_retried_once() {
        let limit = Duration::from_millis(300);
        let http = reqwest::Client::new();
        let answer = send_read_within(http.get(server(1)), limit).await.unwrap();
        assert_eq!(answer.text().await.unwrap(), "ok");
        assert!(send_read_within(http.get(server(2)), limit).await.unwrap_err().is_timeout());
    }
}
