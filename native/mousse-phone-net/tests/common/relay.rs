//! A real `mousse-relay` on loopback and a computer registered on it, for the
//! phone's relay tests.

use std::{path::PathBuf, sync::Arc, time::Duration};

use mousse_net_core::{
    grants::OwnerRef,
    identity::{PublicKey, SoftwareKey},
    pairing::{Arrival, CpaceExchangeFactory, InvitationKind, Ticket},
    relay::{
        machine::AuthorizedKey,
        msg::InvitationEntry,
        proof::{tag_hash, RelayClientKey},
        RelayId, RelayLimits,
    },
    route_select::{Way, WaySet},
    time::UnixTime,
};
use mousse_net_io::{
    pipe::{connect_tcp, route_from_addr, route_uri},
    relay::{AllowSet, Proof, RelayAddr, RelayError, TargetEvent, TargetLink},
    rng::{os_rng, random_bytes},
    store::hex,
    Caller, Host, HostConfig, HostEvent, Limits, ManualClock, SharedSigner,
};
use mousse_relay::{
    server::{self, Running, ServerConfig},
    state::StateDir,
};
use tokio::{net::TcpListener, sync::watch, task::JoinHandle};

const WAIT: Duration = Duration::from_secs(8);

pub async fn within<T>(what: &str, fut: impl std::future::Future<Output = T>) -> T {
    tokio::time::timeout(WAIT, fut)
        .await
        .unwrap_or_else(|_| panic!("timed out: {what}"))
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

pub fn relay_key() -> Arc<RelayClientKey> {
    Arc::new(RelayClientKey::new(SoftwareKey::generate(&mut os_rng())))
}

/// A `mousse-relay` on 127.0.0.1 with observation on.
pub struct TestRelay {
    dir: StateDir,
    path: PathBuf,
    running: Option<Running>,
}

impl TestRelay {
    pub async fn start() -> Self {
        let path =
            std::env::temp_dir().join(format!("mousse-phone-relay-{}", hex(&random_bytes::<8>())));
        let dir = StateDir::init(&path, "127.0.0.1:443", &mut mousse_relay::os_rng()).unwrap();
        let limits = RelayLimits::DEFAULT
            .with_overrides(&[("RELAY_STATE_POLL_MS", 100)])
            .unwrap();
        // A free UDP port for observation (0 would turn it off).
        let udp = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let udp_port = udp.local_addr().unwrap().port();
        drop(udp);
        let running = server::start(ServerConfig {
            state: dir.clone(),
            listen: "127.0.0.1:0".parse().unwrap(),
            limits,
            hosted: None,
            udp_port: Some(udp_port),
        })
        .await
        .unwrap();
        Self {
            dir,
            path,
            running: Some(running),
        }
    }

    pub fn running(&self) -> &Running {
        self.running.as_ref().unwrap()
    }

    #[allow(dead_code)] // The dial tests go by the relay id.
    pub fn identity_key(&self) -> PublicKey {
        self.dir.identity().unwrap().public_key()
    }

    pub fn id(&self) -> RelayId {
        self.running().relay_id
    }

    /// Register `host` here, letting `caller` in; its accept legs become
    /// host connections.
    pub async fn register(&self, host: &Host, caller: &RelayClientKey) -> Registered {
        let reg = relay_key();
        let now = unix_now();
        self.dir
            .update(UnixTime(now), |list| {
                list.authorized
                    .push(AuthorizedKey::listed(reg.fingerprint()))
            })
            .unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        let addr = RelayAddr {
            addr: self.running().local_addr,
            name: None,
        };
        let link = within(
            "register",
            TargetLink::register(&addr, self.id(), reg, Proof::Register, WAIT),
        )
        .await
        .expect("registered");
        let handle = link.handle();
        let (allow, allow_rx) = watch::channel(AllowSet {
            callers: vec![caller.fingerprint()],
            invitations: Vec::new(),
        });
        let (commands, commands_rx) = tokio::sync::mpsc::unbounded_channel();
        let (events_tx, mut events) = tokio::sync::mpsc::unbounded_channel();
        let task = tokio::spawn(link.with_observe(true).run(
            allow_rx,
            commands_rx,
            events_tx,
            Duration::from_secs(10),
            Duration::from_secs(600),
            8,
        ));
        within("first allow-set", async {
            while !matches!(events.recv().await, Some(TargetEvent::AllowSetOk { .. })) {}
        })
        .await;
        let host = host.clone();
        let serve = tokio::spawn(async move {
            while let Some(event) = events.recv().await {
                if let TargetEvent::Incoming { pipe, .. } = event {
                    let host = host.clone();
                    tokio::spawn(async move {
                        // Kept and served until it ends: dropping it would close it.
                        if let Ok(conn) = host.accept_relay(*pipe).await {
                            while conn.accept_stream().await.is_some() {}
                        }
                    });
                }
            }
        });
        Registered {
            handle,
            _task: task,
            _serve: serve,
            _commands: commands,
            allow,
        }
    }
}

impl Drop for TestRelay {
    fn drop(&mut self) {
        drop(self.running.take());
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

/// A registration; dropping it ends it.
pub struct Registered {
    pub handle: [u8; 32],
    _task: JoinHandle<RelayError>,
    _serve: JoinHandle<()>,
    _commands: tokio::sync::mpsc::UnboundedSender<mousse_net_io::relay::TargetCommand>,
    allow: watch::Sender<AllowSet>,
}

impl Registered {
    /// Replaces who the relay lets through: `caller`'s key, or whoever holds the invitation `tag`.
    #[allow(dead_code)] // The dial tests use it.
    pub async fn let_in(&self, caller: Option<&RelayClientKey>, tag: Option<[u8; 32]>) {
        self.allow.send_replace(AllowSet {
            callers: caller
                .map(RelayClientKey::fingerprint)
                .into_iter()
                .collect(),
            invitations: tag
                .map(|tag| InvitationEntry {
                    tag_hash: tag_hash(&tag),
                    expires_at: unix_now() + 600,
                })
                .into_iter()
                .collect(),
        });
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

/// The computer `identity`, with the phone's `caller` paired to it.
pub async fn paired_host(identity: SharedSigner, caller: &Caller) -> Host {
    let config = HostConfig {
        name: "studio".into(),
        state_dir: None,
        owner: OwnerRef::from_bytes([0x5a; 16]),
        limits: Limits::DEFAULT,
        clock: Arc::new(ManualClock::new()),
        ticket_identity: None,
        streams: None,
    };
    let (host, mut events) = Host::new(identity, config, CpaceExchangeFactory).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let pairing = {
        let host = host.clone();
        tokio::spawn(async move {
            if let Ok((tcp, _)) = listener.accept().await {
                if let Ok(conn) = host.accept(tcp, Way::Lan).await {
                    while conn.accept_stream().await.is_some() {}
                }
            }
        })
    };
    let created = host
        .invite(
            InvitationKind::InPerson,
            vec![route_uri(&route_from_addr(addr))],
            Way::Lan,
        )
        .unwrap();
    let ticket = Ticket::from_fragment(&created.fragment).unwrap();
    let pipe = connect_tcp(&route_from_addr(addr)).await.unwrap();
    let join = caller.join(pipe, &ticket, Arrival::InAppScan, "phone");
    let approve = async {
        loop {
            match within("approval", events.recv()).await {
                Some(HostEvent::ApprovalRequested(request)) => {
                    host.approve(&request).unwrap();
                    return;
                }
                Some(_) => continue,
                None => panic!("host events ended"),
            }
        }
    };
    let (joined, ()) = tokio::join!(within("join", join), approve);
    drop(joined.unwrap());
    pairing.abort();
    // The pairing granted the LAN only: the phone comes in through a relay too.
    let grant = host.grants().remove(0);
    host.set_ways(
        grant.id,
        grant.revision,
        WaySet::of(&[Way::Lan, Way::Relay]),
    )
    .unwrap();
    host
}
