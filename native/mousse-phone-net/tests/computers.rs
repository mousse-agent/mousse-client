//! What the phone knows of a computer has one owner, and an end reaches both
//! sides: journeys of the phone's library with the desktop's own helper and a
//! real `mousse-relay`, with the app closed and the computer switched off in
//! the middle.

#[path = "common/desk.rs"]
mod desk;
#[path = "common/phone.rs"]
mod phone;
#[path = "common/relay.rs"]
mod relay;

use std::time::{Duration, Instant};

use desk::{until, Desk};
use mousse_plus_client::standin::PlusStandIn;
use phone::{rt, Phone};
use relay::TestRelay;
use serde_json::{json, Value};

/// A computer registered on `relay`.
fn on_relay(name: &str, relay: &TestRelay) -> Desk {
    let mut desk = Desk::new(name);
    desk.enroll(relay.link());
    desk
}

fn relay() -> TestRelay {
    rt().block_on(TestRelay::start())
}

/// The row of `kind` the phone shows for its only computer.
fn row(phone: &Phone, kind: &str) -> Value {
    let rows = phone.only()["routes"].as_array().unwrap().clone();
    rows.into_iter()
        .find(|row| row["kind"] == kind)
        .unwrap_or_else(|| panic!("no {kind} row"))
}

/// The person is told `text` once: it stays until they have seen it, also
/// after the app was closed, and never comes again.
fn told_once(phone: &mut Phone, text: &str) {
    until("the person is told", || !phone.told().is_empty());
    assert_eq!(phone.told(), [text]);
    phone.reopen();
    assert_eq!(phone.told(), [text]);
    let id = phone.shows()["notices"][0]["id"].clone();
    phone.control_quietly(json!({"op": "notice_seen", "id": id}));
    until("the notice is gone", || phone.told().is_empty());
    phone.reopen();
    assert!(phone.told().is_empty());
}

/// Nothing of a computer is left on the phone, now and after a restart.
fn forgot(phone: &mut Phone, desk: &Desk) {
    for restarted in [false, true] {
        if restarted {
            phone.reopen();
        }
        assert!(phone.computers().is_empty(), "restarted: {restarted}");
    }
    let of_it: Vec<String> = phone
        .files()
        .into_iter()
        .filter(|file| file.contains(&desk.identity))
        .collect();
    assert!(of_it.is_empty(), "{of_it:?}");
}

// 1. One owner.

/// All the phone keeps of a computer is in the shared store: put on a folder
/// that has only that file, the app shows the same computer, with the same
/// routes on and off.
#[test]
fn everything_the_phone_knows_of_a_computer_is_in_the_shared_store() {
    let relay = relay();
    let mut desk = on_relay("studio", &relay);
    let mut phone = Phone::new();
    phone.pair(&mut desk, "relay");
    phone.connected("relay");
    phone
        .control(json!({
            "op": "route_add", "request": 1, "identity": desk.identity,
            "kind": "address", "address": "studio.example:47100"
        }))
        .unwrap();
    let typed = row(&phone, "public")["id"].as_str().unwrap().to_owned();
    phone.row(&desk, &typed, "disable");
    phone.row(&desk, "automatic-quic", "disable");
    let shown = |phone: &Phone| {
        let mut computer = phone.only();
        for changing in [
            "generation",
            "state",
            "path",
            "deadline",
            "candidate",
            "companion",
            "reason",
            "app_ready",
            "appReady",
        ] {
            computer.as_object_mut().unwrap().remove(changing);
        }
        for row in computer["routes"].as_array_mut().unwrap() {
            row["active"] = Value::Null;
            row["failure"] = Value::Null;
        }
        computer
    };
    let before = shown(&phone);
    assert_eq!(row(&phone, "public")["enabled"], false);
    assert_eq!(row(&phone, "quic")["enabled"], false);
    phone.close();

    let mut copy = Phone::closed();
    std::fs::copy(phone.dir.join("peers.json"), copy.dir.join("peers.json")).unwrap();
    copy.open();
    assert_eq!(shown(&copy), before);
}

// 2. One entry per computer.

/// A computer paired by hand that is on the Mousse ID too is one entry. Signing
/// out takes only what the Mousse ID gave: that computer stays, paired, and the
/// one that was only on the Mousse ID goes.
#[test]
fn a_computer_paired_by_hand_and_on_the_mousse_id_is_one_entry() {
    let plus = PlusStandIn::start();
    let mut both = Desk::on_plus("both", &plus);
    let mut only_id = Desk::on_plus("only-id", &plus);
    let mut phone = Phone::new();
    phone.sees(&both);
    phone.sees(&only_id);
    phone.pair(&mut both, "lan");
    phone.connected("lan");
    both.sign_in(&plus);
    only_id.sign_in(&plus);
    phone.sign_in(&plus);
    only_id.allow(&phone.identity);

    let of = |phone: &Phone, desk: &Desk| {
        let mut all = phone.computers();
        all.retain(|c| c["identity"] == desk.identity);
        assert!(all.len() < 2, "{all:?}");
        all.pop()
    };
    until("both are listed and connected", || {
        let (a, b) = (of(&phone, &both), of(&phone, &only_id));
        a.is_some_and(|a| a["paired"] == true && a["account"] == true && a["state"] == "connected")
            && b.is_some_and(|b| b["paired"] == false && b["state"] == "connected")
    });
    assert_eq!(phone.computers().len(), 2);
    phone.reopen();
    assert_eq!(phone.computers().len(), 2);

    phone.app().plus_unlink(None).unwrap();
    until("only the paired one is left", || {
        phone.computers().len() == 1
    });
    let left = phone.only();
    assert_eq!(left["identity"], both.identity);
    assert_eq!(
        (&left["paired"], &left["account"]),
        (&json!(true), &json!(false))
    );
    phone.connected("lan");
    assert!(phone.told().is_empty(), "the person did that themselves");
    phone.reopen();
    phone.connected("lan");
}

// 3. An end reaches the other side.

/// Removed on the computer while the two are connected, or while the app is
/// closed: the computer is gone from the phone, which says who did it. The two
/// can pair again at once.
#[test]
fn a_computer_that_removed_the_phone_is_gone_from_it() {
    let mut desk = Desk::new("studio");
    let mut phone = Phone::new();
    for app_closed in [false, true] {
        phone.pair(&mut desk, "lan");
        phone.connected("lan");
        assert!(phone.told().is_empty());
        if app_closed {
            phone.close();
        }
        desk.remove(&phone.identity.clone());
        if app_closed {
            phone.open();
        }
        until("the computer is gone", || phone.computers().is_empty());
        told_once(
            &mut phone,
            "studio removed this phone. Pair them again to use it.",
        );
        forgot(&mut phone, &desk);
        until("the computer has nothing left to tell", || {
            !desk.knows(&phone.identity)
        });
    }
}

/// The same for a phone that only a relay reaches.
#[test]
fn a_phone_behind_a_relay_hears_that_it_was_removed_while_closed() {
    let relay = relay();
    let mut desk = on_relay("studio", &relay);
    let mut phone = Phone::new();
    phone.pair(&mut desk, "relay");
    phone.connected("relay");
    phone.close();
    desk.remove(&phone.identity.clone());
    phone.open();
    until("the computer is gone", || phone.computers().is_empty());
    assert_eq!(
        phone.told(),
        ["studio removed this phone. Pair them again to use it."]
    );
    forgot(&mut phone, &desk);
}

/// Removed on the phone: the computer lets it go too, over the network they
/// share or a relay, and when it is off at that moment, once it is back, though
/// the app was closed meanwhile.
#[test]
fn a_removal_on_the_phone_reaches_the_computer() {
    let relay = relay();
    for way in ["lan", "relay"] {
        for off in [false, true] {
            let mut desk = on_relay("studio", &relay);
            let mut phone = Phone::new();
            phone.pair(&mut desk, way);
            phone.connected(if way == "lan" { "lan" } else { "relay" });
            assert!(desk.knows(&phone.identity));
            if off {
                desk.off();
            }
            phone.app().forget_computer(desk.identity.clone()).unwrap();
            assert!(phone.computers().is_empty(), "gone at once");
            if off {
                phone.reopen();
                assert!(phone.computers().is_empty());
                desk.start();
            }
            until("the computer lets the phone go", || {
                !desk.knows(&phone.identity)
            });
            until("the phone keeps nothing of it", || {
                !phone.files().iter().any(|f| f.contains(&desk.identity))
            });
            assert!(phone.told().is_empty(), "the person did that themselves");
            forgot(&mut phone, &desk);
        }
    }
}

/// Paired again before the computer heard of the removal: nothing of the old
/// end takes the new pairing away.
#[test]
fn pairing_again_before_the_computer_heard_of_a_removal_holds() {
    let mut desk = Desk::new("studio");
    let mut phone = Phone::new();
    phone.pair(&mut desk, "lan");
    phone.connected("lan");
    desk.off();
    phone.app().forget_computer(desk.identity.clone()).unwrap();
    phone.app().on_background().unwrap();
    desk.start();
    phone.pair(&mut desk, "lan");
    phone.app().on_foreground().unwrap();
    phone.connected("lan");
    let until = Instant::now() + Duration::from_secs(5);
    while Instant::now() < until {
        assert_eq!(phone.only()["state"], "connected");
        assert!(desk.knows(&phone.identity));
        std::thread::sleep(Duration::from_millis(100));
    }
    phone.reopen();
    phone.connected("lan");
}

/// After Remove, scanning a code, a link with its digits, and a typed address
/// each bring the computer back as one entry on both sides: one that was only
/// paired and one of the Mousse ID, that heard of the removal or not yet.
#[test]
fn a_removed_computer_can_be_paired_again_in_every_way() {
    type Pair = fn(&Phone, &mut Desk);
    let every: [(&str, Pair); 3] = [
        ("scanned", |phone, desk| phone.pair(desk, "lan")),
        ("link", Phone::pair_by_link),
        ("address", Phone::pair_by_address),
    ];
    let plus = PlusStandIn::start();
    for on_the_id in [false, true] {
        let mut desk = Desk::on_plus("attic", &plus);
        let mut phone = Phone::new();
        phone.sees(&desk);
        if on_the_id {
            desk.sign_in(&plus);
            phone.sign_in(&plus);
            desk.allow(&phone.identity);
        } else {
            phone.pair(&mut desk, "lan");
        }
        phone.connected("lan");
        for heard in [true, false] {
            for (how, pair) in every {
                let case = format!("{how}, on the Mousse ID {on_the_id}, heard {heard}");
                if !heard {
                    desk.off();
                }
                phone.app().forget_computer(desk.identity.clone()).unwrap();
                assert!(phone.computers().is_empty(), "{case}");
                if heard {
                    until("the computer lets the phone go", || {
                        !desk.knows(&phone.identity)
                    });
                } else {
                    // Nobody tells it before the pairing does.
                    phone.app().on_background().unwrap();
                    desk.start();
                }
                pair(&phone, &mut desk);
                phone.app().on_foreground().unwrap();
                for restarted in [false, true] {
                    if restarted {
                        phone.reopen();
                    }
                    phone.connected("lan");
                    assert_eq!(phone.only()["paired"], true, "{case}");
                    assert_eq!(desk.rows(&phone.identity).len(), 1, "{case}");
                }
            }
        }
        assert!(phone.told().is_empty(), "the person did that themselves");
        if on_the_id {
            // Paired again, the Mousse ID may link it too: still one entry.
            desk.call("plus.unlink", json!({}));
            desk.sign_in(&plus);
            plus.expire_account_cache();
            phone.app().account_refresh().unwrap();
            until("both link it", || {
                let computer = phone.only();
                computer["paired"] == true && computer["account"] == true
            });
            phone.connected("lan");
            assert_eq!(desk.rows(&phone.identity).len(), 1);
        }
    }
}

/// A computer that leaves the Mousse ID, with the app open or closed, is gone
/// from the phone, which says so. One paired by hand as well stays.
#[test]
fn a_computer_that_left_the_mousse_id_is_gone_from_the_phone() {
    let plus = PlusStandIn::start();
    let mut desk = Desk::on_plus("attic", &plus);
    let mut phone = Phone::new();
    phone.sees(&desk);
    phone.sign_in(&plus);
    for app_closed in [false, true] {
        desk.sign_in(&plus);
        desk.allow(&phone.identity);
        phone.reopen();
        until("connected", || {
            phone
                .computers()
                .first()
                .is_some_and(|c| c["state"] == "connected")
        });
        if app_closed {
            phone.close();
        }
        desk.call("plus.unlink", json!({}));
        if app_closed {
            phone.open();
        }
        until("the computer is gone", || phone.computers().is_empty());
        let told = phone.told();
        assert_eq!(told.len(), 1, "{told:?}");
        assert!(
            told[0].starts_with("attic ") && told[0].contains("your Mousse ID"),
            "{told:?}"
        );
        let text = told[0].clone();
        told_once(&mut phone, &text);
        forgot(&mut phone, &desk);
    }
}

/// A computer of the Mousse ID that was removed on the phone does not come back
/// with the next list, on either side, though it stays on the Mousse ID, nor
/// when it signs out and in again; it hears of the removal from the phone, also
/// with Mousse's servers away.
#[test]
fn a_removed_computer_of_the_mousse_id_does_not_come_back() {
    let plus = PlusStandIn::start();
    let mut desk = Desk::on_plus("attic", &plus);
    let mut phone = Phone::new();
    phone.sees(&desk);
    desk.sign_in(&plus);
    phone.sign_in(&plus);
    desk.allow(&phone.identity);
    phone.connected("lan");
    plus.refuse_all(Some("internal"));
    phone.app().forget_computer(desk.identity.clone()).unwrap();
    assert!(phone.computers().is_empty());
    phone.reopen();
    assert!(phone.computers().is_empty(), "back after a restart");
    plus.refuse_all(None);
    until("the computer lets the phone go", || {
        !desk.knows(&phone.identity)
    });
    // Another computer signs in: both take a newer list, which names them still.
    let mut other = Desk::on_plus("cellar", &plus);
    other.sign_in(&plus);
    plus.expire_account_cache();
    until("the computer has the newer list", || {
        let listed = desk.call("account.devices", json!({})).to_string();
        assert!(!listed.contains(&phone.identity), "the phone is back");
        listed.contains(&other.identity)
    });
    phone.app().account_refresh().unwrap();
    for restarted in [false, true] {
        if restarted {
            phone.reopen();
        }
        until("the phone has the newer list", || {
            !phone.computers().is_empty()
        });
        let shown = phone.computers();
        assert_eq!(shown.len(), 1, "restarted {restarted}: {shown:?}");
        assert_eq!(shown[0]["identity"], other.identity.as_str());
        assert!(
            !desk.knows(&phone.identity),
            "the list brought the phone back"
        );
    }
    assert!(phone.told().is_empty(), "the person did that themselves");

    // The computer signs out and in again: a new member of the same Mousse ID.
    desk.call("plus.unlink", json!({}));
    desk.sign_in(&plus);
    plus.expire_account_cache();
    phone.app().account_refresh().unwrap();
    let end = Instant::now() + Duration::from_secs(6);
    while Instant::now() < end {
        let shown = phone.computers();
        assert!(
            shown
                .iter()
                .all(|c| c["identity"] != desk.identity.as_str()),
            "back after the computer signed in again: {shown:?}"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
    phone.reopen();
    assert_eq!(phone.only()["identity"], other.identity.as_str());

    // The phone signs out and in itself: it starts from the whole list, and
    // the computer asks about it as about any new phone.
    phone.app().plus_unlink(None).unwrap();
    until("nothing is left", || phone.computers().is_empty());
    phone.sign_in(&plus);
    until("the computer waits for a yes", || {
        let shown = phone.computers();
        shown
            .iter()
            .any(|c| c["identity"] == desk.identity.as_str() && c["reason"] == "awaiting_approval")
    });
}

// 4. A way that is off.

/// The computer turned off the way the phone came by: the phone comes by another
/// one at once, and says in plain words what is wrong with the first.
#[test]
fn a_way_the_computer_turned_off_leaves_the_others() {
    let relay = relay();
    let mut desk = on_relay("studio", &relay);
    let mut phone = Phone::new();
    phone.sees(&desk);
    phone.pair(&mut desk, "relay");
    phone.connected("lan");
    desk.set_ways(&phone.identity, &["relay"]);
    phone.connected("relay");
    until("the phone says why", || {
        row(&phone, "lan")["failure"] == "That way is turned off for this device."
    });
    phone.reopen();
    phone.connected("relay");
}

/// The computer turned off the only way there is, and on again: the phone says
/// so meanwhile, and uses it again at once. (`dial_tests.rs` has the relay's own
/// health, which only shows with a second relay.)
#[test]
fn a_relay_turned_off_on_the_computer_is_used_again_once_it_is_on() {
    let relay = relay();
    let mut desk = on_relay("studio", &relay);
    let mut phone = Phone::new();
    phone.pair(&mut desk, "relay");
    phone.connected("relay");
    desk.set_ways(&phone.identity, &["lan"]);
    for restarted in [false, true] {
        if restarted {
            phone.reopen();
        }
        until("the phone says why", || {
            let computer = phone.only();
            computer["state"] == "offline" && computer["reason"] == "route_not_allowed"
        });
        assert_eq!(
            row(&phone, "relay")["failure"],
            "That way is turned off for this device."
        );
    }
    desk.set_ways(&phone.identity, &["lan", "relay"]);
    // Well within the 300 s a bad relay is left alone.
    phone.connected("relay");
    assert_eq!(phone.only()["reason"], Value::Null);
}

/// Turned off on the phone, a way is not used, though it is the better one and
/// the computer would take it.
#[test]
fn a_way_turned_off_on_the_phone_is_not_used() {
    let relay = relay();
    let mut desk = on_relay("studio", &relay);
    let mut phone = Phone::new();
    phone.sees(&desk);
    phone.pair(&mut desk, "relay");
    phone.connected("lan");
    phone.row(&desk, "automatic-lan", "disable");
    phone.connected("relay");
    phone.reopen();
    phone.connected("relay");
    let until_then = Instant::now() + Duration::from_secs(5);
    while Instant::now() < until_then {
        assert_ne!(phone.only()["path"], "lan");
        std::thread::sleep(Duration::from_millis(100));
    }
    phone.row(&desk, "automatic-lan", "enable");
    phone.connected("lan");
}

// 5. Mousse's servers away.

/// A phone that knows a computer of the Mousse ID goes on using it through the
/// relay with Mousse's servers away or slow, also after a restart of the app.
#[test]
fn a_known_computer_works_with_mousse_servers_away_or_slow() {
    let plus = PlusStandIn::start();
    let relay = relay();
    let mut desk = Desk::on_plus("attic", &plus);
    desk.enroll(relay.link());
    let mut phone = Phone::new();
    desk.sign_in(&plus);
    phone.sign_in(&plus);
    desk.allow(&phone.identity);
    phone.connected("relay");

    plus.refuse_all(Some("internal"));
    phone.reopen();
    phone.connected("relay");
    plus.refuse_all(None);

    for path in [
        "token",
        "account/devices",
        "dir/get",
        "inbox/fetch",
        "relays",
    ] {
        plus.set_answer_delay_ms(&format!("/v1/{path}"), 30_000);
    }
    phone.reopen();
    let start = Instant::now();
    phone.connected("relay");
    assert!(
        start.elapsed() < Duration::from_secs(8),
        "{:?}",
        start.elapsed()
    );
    assert_eq!(phone.computers().len(), 1);
    assert!(phone.told().is_empty());
}

// 6. The files of the version before.

/// A phone with the old files starts, says once what it needs, and leaves none
/// of them behind. Then everything works.
#[test]
fn a_phone_with_the_old_files_starts_over_and_says_so() {
    let mut desk = Desk::new("studio");
    let mut phone = Phone::closed();
    let computer = "04".repeat(65);
    let old = [
        (
            "peers.json",
            json!({"version": 1, "peers": [{"name": "Studio", "identity": computer,
            "role": "owner", "routes": ["tcp://127.0.0.1:9"], "last_route": null, "paired_at": 1}]})
            .to_string(),
        ),
        (
            &format!("caller-relay/{computer}/routes.json"),
            r#"{"manual":["tcp://127.0.0.1:9"]}"#.into(),
        ),
        (&format!("caller-relay/{computer}/credentials"), "{}".into()),
    ];
    for (file, text) in &old {
        let path = phone.dir.join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    phone.open();
    assert!(phone.computers().is_empty());
    assert!(
        !phone.files().iter().any(|f| f.starts_with("caller-relay/")),
        "{:?}",
        phone.files()
    );
    let kept = std::fs::read_to_string(phone.dir.join("peers.json")).unwrap_or_default();
    assert!(!kept.contains(&computer));
    told_once(
        &mut phone,
        "After this update, pair your computers with this phone once more.",
    );
    phone.pair(&mut desk, "lan");
    phone.connected("lan");
}

/// The same for a phone that was signed in: one sentence says both, the old
/// list and the old link go, and the phone is not signed in.
#[test]
fn a_phone_that_was_signed_in_before_the_update_says_so_too() {
    let plus = PlusStandIn::start();
    let mut phone = Phone::new();
    phone.sign_in(&plus);
    phone.close();
    let listed = "0a".repeat(65);
    let account = phone
        .files()
        .into_iter()
        .find(|file| file.ends_with("/account.json"))
        .expect("the phone's account file");
    std::fs::write(
        phone.dir.join(&account),
        json!({"version": 1, "devices": [{"identity": listed}]}).to_string(),
    )
    .unwrap();
    std::fs::write(
        phone.dir.join("peers.json"),
        json!({"version": 1, "peers": [{"name": "Studio", "identity": listed,
            "role": "owner", "routes": [], "last_route": null, "paired_at": 1}]})
        .to_string(),
    )
    .unwrap();
    phone.open();
    told_once(
        &mut phone,
        "After this update, pair your computers once more and sign in to your Mousse ID again.",
    );
    assert!(phone.computers().is_empty());
    for file in phone.files() {
        let text = std::fs::read(phone.dir.join(&file)).unwrap();
        assert!(!String::from_utf8_lossy(&text).contains(&listed), "{file}");
    }
    let status = phone.app().plus_open(plus.url()).unwrap();
    assert_eq!(status.state, "unlinked");
    phone.sign_in(&plus);
}
