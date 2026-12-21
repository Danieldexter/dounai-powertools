//! 性能基准/维护验收小工具（不触碰真实数据目录：所有参数由调用方显式传入临时目录与只读源路径）。
//!
//! 用法：
//!   bench idle   <data_dir> <sessions_dir> <idb_dir> <prefs_file> <seconds>
//!   bench stress <data_dir> <sessions_dir> <idb_dir> <prefs_file> <count>
//!   bench exit   <data_dir> <sessions_dir> <idb_dir> <prefs_file>
//!   bench inspect <data_dir>

use dounai_core::engine::{CoreEngine, RefreshOpts};
use dounai_core::paths::AppPaths;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

fn file_len(p: &Path) -> u64 {
    std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

fn sidecar(db: &Path, suffix: &str) -> PathBuf {
    let mut os = db.as_os_str().to_os_string();
    os.push(suffix);
    PathBuf::from(os)
}

fn open_engine(data_dir: &str, sessions_dir: &str, idb_dir: &str, prefs_file: &str) -> Result<CoreEngine, String> {
    let paths = AppPaths::with_dirs(PathBuf::from(data_dir), PathBuf::from(sessions_dir));
    let mut paths = paths;
    paths.set_idb_dir(PathBuf::from(idb_dir));
    paths.set_prefs_file(PathBuf::from(prefs_file));
    paths.ensure_dirs().map_err(|e| e.to_string())?;
    CoreEngine::open(paths)
}

fn sizes(db: &Path) -> (u64, u64, u64) {
    (file_len(db), file_len(&sidecar(db, "-wal")), file_len(&sidecar(db, "-shm")))
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        eprintln!("usage: bench <idle|stress|exit|inspect> <data_dir> ...");
        std::process::exit(2);
    }
    let mode = args[1].as_str();
    let data_dir = &args[2];
    let db = PathBuf::from(data_dir).join("history.db");

    match mode {
        "inspect" => {
            let conn = rusqlite::Connection::open(&db).expect("open db");
            let uv: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap_or(-1);
            let pc: i64 = conn.query_row("PRAGMA page_count", [], |r| r.get(0)).unwrap_or(-1);
            let ps: i64 = conn.query_row("PRAGMA page_size", [], |r| r.get(0)).unwrap_or(-1);
            let freelist: i64 = conn.query_row("PRAGMA freelist_count", [], |r| r.get(0)).unwrap_or(-1);
            let table_count = |t: &str| -> i64 {
                conn.query_row(&format!("SELECT COUNT(*) FROM {t}"), [], |r| r.get(0)).unwrap_or(-1)
            };
            let fts_sql: String = conn
                .query_row("SELECT COALESCE(sql,'') FROM sqlite_master WHERE type='table' AND name='messages_fts'", [], |r| r.get(0))
                .unwrap_or_default();
            println!(
                "{{\"user_version\":{uv},\"page_count\":{pc},\"page_size\":{ps},\"freelist\":{freelist},\"messages\":{},\"messages_fts_rows\":{},\"turns_v2\":{},\"samples\":{},\"anomaly_events\":{},\"fts_sql\":{}}}",
                table_count("messages"),
                table_count("messages_fts"),
                table_count("turns_v2"),
                table_count("samples"),
                table_count("anomaly_events"),
                serde_json::to_string(&fts_sql).unwrap_or_else(|_| "\"\"".into())
            );
        }
        "idle" => {
            if args.len() < 7 {
                eprintln!("idle needs: data_dir sessions_dir idb_dir prefs_file seconds");
                std::process::exit(2);
            }
            let secs: u64 = args[6].parse().unwrap_or(60);
            let mut eng = open_engine(data_dir, &args[3], &args[4], &args[5]).expect("open engine");
            let t0 = Instant::now();
            let _ = eng.refresh(RefreshOpts { force: false, now: None, chat_title: None });
            let changes0 = eng.store.conn.total_changes();
            let (db0, wal0, _) = sizes(&db);
            let mut tick: u64 = 0;
            loop {
                std::thread::sleep(Duration::from_millis(400));
                tick += 1;
                if tick == 1 || tick % 20 == 0 {
                    let _ = eng.refresh(RefreshOpts { force: false, now: None, chat_title: None });
                }
                if t0.elapsed() >= Duration::from_secs(secs) {
                    break;
                }
            }
            let changes1 = eng.store.conn.total_changes();
            let (db1, wal1, shm1) = sizes(&db);
            println!(
                "RESULT {{\"mode\":\"idle\",\"seconds\":{},\"ticks\":{tick},\"refreshes\":{},\"total_changes\":{},\"db_bytes\":[{} , {}],\"wal_bytes\":[{},{}],\"shm_bytes\":{shm1}}}",
                t0.elapsed().as_secs(),
                (tick / 20) + 1,
                changes1 - changes0,
                db0,
                db1,
                wal0,
                wal1
            );
        }
        "stress" => {
            if args.len() < 7 {
                eprintln!("stress needs: data_dir sessions_dir idb_dir prefs_file count");
                std::process::exit(2);
            }
            let n: u64 = args[6].parse().unwrap_or(1000);
            let mut eng = open_engine(data_dir, &args[3], &args[4], &args[5]).expect("open engine");
            let _ = eng.refresh(RefreshOpts { force: true, now: None, chat_title: None });
            let changes0 = eng.store.conn.total_changes();
            let (db0, wal0, _) = sizes(&db);
            let t0 = Instant::now();
            for _ in 0..n {
                let _ = eng.refresh(RefreshOpts { force: false, now: None, chat_title: None });
            }
            let ms = t0.elapsed().as_secs_f64() * 1000.0;
            let changes1 = eng.store.conn.total_changes();
            let (db1, wal1, _) = sizes(&db);
            println!(
                "RESULT {{\"mode\":\"stress\",\"count\":{n},\"elapsed_ms\":{:.1},\"ms_per_op\":{:.4},\"total_changes\":{},\"db_bytes\":[{},{}],\"wal_bytes\":[{},{}]}}",
                ms,
                ms / n as f64,
                changes1 - changes0,
                db0,
                db1,
                wal0,
                wal1
            );
        }
        "exit" => {
            if args.len() < 6 {
                eprintln!("exit needs: data_dir sessions_dir idb_dir prefs_file");
                std::process::exit(2);
            }
            let mut eng = open_engine(data_dir, &args[3], &args[4], &args[5]).expect("open engine");
            let _ = eng.refresh(RefreshOpts { force: true, now: None, chat_title: None });
            let _ = eng.refresh(RefreshOpts { force: false, now: None, chat_title: None });
            // 模拟旧版 app.exit(0)：不做显式 shutdown/close，直接退出进程
            std::mem::forget(eng);
            std::process::exit(0);
        }
        "exit-clean" => {
            if args.len() < 6 {
                eprintln!("exit-clean needs: data_dir sessions_dir idb_dir prefs_file");
                std::process::exit(2);
            }
            let mut eng = open_engine(data_dir, &args[3], &args[4], &args[5]).expect("open engine");
            let _ = eng.refresh(RefreshOpts { force: true, now: None, chat_title: None });
            let _ = eng.refresh(RefreshOpts { force: false, now: None, chat_title: None });
            let t0 = Instant::now();
            eng.shutdown();
            let shutdown_ms = t0.elapsed().as_secs_f64() * 1000.0;
            drop(eng);
            let (db_b, wal_b, shm_b) = sizes(&db);
            println!(
                "RESULT {{\"mode\":\"exit-clean\",\"shutdown_ms\":{:.1},\"db_bytes\":{db_b},\"wal_bytes\":{wal_b},\"shm_bytes\":{shm_b}}}",
                shutdown_ms
            );
            std::process::exit(0);
        }
        "migrate" => {
            if args.len() < 6 {
                eprintln!("migrate needs: data_dir sessions_dir idb_dir prefs_file");
                std::process::exit(2);
            }
            let t0 = Instant::now();
            let mut eng = open_engine(data_dir, &args[3], &args[4], &args[5]).expect("open engine");
            let open_ms = t0.elapsed().as_secs_f64() * 1000.0;
            let t1 = Instant::now();
            eng.shutdown();
            let shutdown_ms = t1.elapsed().as_secs_f64() * 1000.0;
            drop(eng);
            let (db_b, wal_b, shm_b) = sizes(&db);
            println!(
                "RESULT {{\"mode\":\"migrate\",\"open_ms\":{:.1},\"shutdown_ms\":{:.1},\"db_bytes\":{db_b},\"wal_bytes\":{wal_b},\"shm_bytes\":{shm_b}}}",
                open_ms, shutdown_ms
            );
        }
        "maintain" => {
            if args.len() < 6 {
                eprintln!("maintain needs: data_dir sessions_dir idb_dir prefs_file");
                std::process::exit(2);
            }
            let mut eng = open_engine(data_dir, &args[3], &args[4], &args[5]).expect("open engine");
            let t0 = Instant::now();
            let rep = eng.maintenance(true, true, true);
            let ms = t0.elapsed().as_secs_f64() * 1000.0;
            eng.shutdown();
            drop(eng);
            let (db_b, wal_b, shm_b) = sizes(&db);
            match rep {
                Ok(r) => println!(
                    "RESULT {{\"mode\":\"maintain\",\"elapsed_ms\":{:.1},\"report\":{},\"db_bytes\":{db_b},\"wal_bytes\":{wal_b},\"shm_bytes\":{shm_b}}}",
                    ms,
                    serde_json::to_string(&r).unwrap_or_default()
                ),
                Err(e) => println!("RESULT {{\"mode\":\"maintain\",\"error\":\"{}\"}}", e.replace('"', "'")),
            }
        }
        other => {
            eprintln!("unknown mode: {other}");
            std::process::exit(2);
        }
    }
}