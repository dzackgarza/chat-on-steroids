use std::{
    io::{Read, Write},
    net::{Shutdown, TcpListener, TcpStream},
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
};

#[derive(Default)]
struct Wire {
    cut: bool,
    loses_after: Option<usize>,
    lost: usize,
    links: Vec<TcpStream>,
}

pub struct Tunnel {
    address: String,
    wire: Arc<Mutex<Wire>>,
}

impl Tunnel {
    pub fn open(proxy: Option<String>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let wire = Arc::new(Mutex::new(Wire::default()));
        let shared = wire.clone();
        thread::spawn(move || {
            for client in listener.incoming() {
                let (wire, proxy) = (shared.clone(), proxy.clone());
                thread::spawn(move || link(client.unwrap(), proxy, &wire));
            }
        });
        Self { address, wire }
    }

    pub fn url(&self) -> String {
        format!("http://{}", self.address)
    }

    pub fn cut(&self) {
        let mut wire = self.wire.lock().unwrap();
        wire.cut = true;
        for link in wire.links.drain(..) {
            let _ = link.shutdown(Shutdown::Both);
        }
    }

    pub fn lose_answers_after(&self, sent: usize) {
        self.wire.lock().unwrap().loses_after = Some(sent);
    }

    pub fn lost(&self) -> usize {
        self.wire.lock().unwrap().lost
    }

    pub fn restore(&self) {
        let mut wire = self.wire.lock().unwrap();
        wire.cut = false;
        wire.loses_after = None;
    }
}

fn link(mut client: TcpStream, proxy: Option<String>, wire: &Mutex<Wire>) {
    let mut head = Vec::new();
    let mut byte = [0];
    while !head.ends_with(b"\r\n\r\n") {
        if !matches!(client.read(&mut byte), Ok(1)) {
            return;
        }
        head.push(byte[0]);
    }
    if wire.lock().unwrap().cut {
        return;
    }
    let target = str::from_utf8(&head)
        .unwrap()
        .split_whitespace()
        .nth(1)
        .unwrap();
    let Ok(mut server) = TcpStream::connect(proxy.as_deref().unwrap_or(target)) else {
        return;
    };
    if proxy.is_some() {
        server.write_all(&head).unwrap();
    } else {
        client.write_all(b"HTTP/1.1 200 OK\r\n\r\n").unwrap();
    }
    {
        let mut wire = wire.lock().unwrap();
        if wire.cut {
            return;
        }
        wire.links
            .extend([client.try_clone().unwrap(), server.try_clone().unwrap()]);
    }
    let sent = AtomicUsize::new(0);
    thread::scope(|scope| {
        scope.spawn(|| {
            relay(&client, &server, wire, |wire, bytes| {
                if wire.loses_after.is_some() {
                    sent.fetch_add(bytes, Ordering::SeqCst);
                }
                true
            })
        });
        relay(&server, &client, wire, |mut wire, bytes| {
            let kept = wire
                .loses_after
                .is_none_or(|limit| sent.load(Ordering::SeqCst) < limit);
            if !kept {
                wire.lost += bytes;
            }
            kept
        });
    });
}

fn relay(
    mut from: &TcpStream,
    mut to: &TcpStream,
    wire: &Mutex<Wire>,
    keep: impl Fn(MutexGuard<Wire>, usize) -> bool,
) {
    let mut buffer = [0; 16384];
    while let Ok(count @ 1..) = from.read(&mut buffer) {
        if keep(wire.lock().unwrap(), count) && to.write_all(&buffer[..count]).is_err() {
            break;
        }
    }
    let _ = from.shutdown(Shutdown::Both);
    let _ = to.shutdown(Shutdown::Both);
}
