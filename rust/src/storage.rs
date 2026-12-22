use super::*;
pub fn valid_id(id: &str) -> bool {
    id.strip_prefix("session-").is_some_and(|s| {
        (1..=64).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == 45)
    })
}
pub fn atomic(path: &Path, data: &[u8]) -> Result<()> {
    let mut f = tempfile::NamedTempFile::new_in(path.parent().context("路径无效")?)?;
    f.write_all(data)?;
    f.as_file().sync_all()?;
    f.persist(path)?;
    Ok(())
}
pub fn read_small(path: &Path) -> Result<Vec<u8>> {
    let mut v = vec![];
    File::open(path)?.take(2097153).read_to_end(&mut v)?;
    ensure!(v.len() <= 2097152, "文件超过 2 MiB");
    Ok(v)
}
fn keys(v: &V, allowed: &str) -> Result<()> {
    for k in v.as_object().context("配置格式错误")?.keys() {
        ensure!(allowed.split_whitespace().any(|s| s == k), "未知配置项 {k}")
    }
    Ok(())
}
fn draft(v: &V) -> Result<()> {
    ensure!(
        v["content"].as_str().is_some_and(|s| s.len() <= 196608)
            && matches!(strval(v, "mode"), "text" | "hex")
            && matches!(strval(v, "encoding"), "utf-8" | "ascii" | "gbk")
            && matches!(strval(v, "ending"), "cr" | "lf" | "crlf" | "none"),
        "指令格式无效"
    );
    Ok(())
}
pub fn config(mut c: V, share: bool) -> Result<V> {
    ensure!(
        serde_json::to_vec(&c)?.len() <= 2097152 && c["schema"] == 1,
        "配置过大或版本错误"
    );
    keys(&c, "schema devices activeId commands ui")?;
    if c["ui"].is_null() {
        c["ui"] = json!({})
    }
    keys(
        &c["ui"],
        "alwaysTop rememberInput autoUpdate privacyVersion jlink logTheme levelColors deviceComplete",
    )?;
    let legacy = c["ui"]["privacyVersion"] != 1;
    if legacy || share {
        c["ui"]["rememberInput"] = json!(false);
        c["ui"]["autoUpdate"] = json!(false)
    }
    c["ui"]["privacyVersion"] = json!(1);
    if !c["ui"]["jlink"].is_null() {
        port::validate(&c["ui"]["jlink"])?
    }
    let remember = c["ui"]["rememberInput"] == true;
    let ds = c["devices"].as_array_mut().context("缺少设备列表")?;
    ensure!(ds.len() <= 4, "设备超过四路");
    let mut ids = HashSet::new();
    for d in ds {
        keys(
            d,
            "id path baud customBaud receiveEncoding receiveNewline params draft history group mode logFontSize interval inputUncertain wrapLines showMeta capture highlight onlyMatches autoscroll kind rtt",
        )?;
        let id = strval(d, "id");
        ensure!(
            valid_id(id)
                && ids.insert(id.to_owned())
                && (1..=12000000).contains(&strval(d, "baud").parse::<u32>()?)
                && strval(d, "path").len() <= 256,
            "设备配置无效"
        );
        keys(&d["params"], "data parity stop flow")?;
        keys(&d["draft"], "content mode encoding ending")?;
        draft(&d["draft"])?;
        if !d["rtt"].is_null() {
            port::validate(&d["rtt"])?
        }
        if legacy || share {
            d["capture"] = json!(false)
        }
        if !remember {
            d["draft"]["content"] = json!("");
            d["history"] = json!([])
        }
        let h = d["history"].as_array().context("历史格式错误")?;
        ensure!(h.len() <= 100, "历史超过上限");
        for p in h {
            keys(p, "content mode encoding ending time")?;
            draft(p)?
        }
    }
    ensure!(
        strval(&c, "activeId").is_empty() || ids.contains(strval(&c, "activeId")),
        "活动会话无效"
    );
    let groups = c["commands"].as_object().context("缺少指令")?;
    ensure!(
        ["rtt", "at", "binary", "custom"]
            .iter()
            .all(|g| groups.contains_key(*g))
            && groups.len() <= 36,
        "分组无效"
    );
    for (k, v) in groups {
        ensure!(
            matches!(k.as_str(), "rtt" | "at" | "binary" | "custom")
                || k.starts_with("g:") && (3..=34).contains(&k.chars().count()),
            "分组名无效"
        );
        let list = v.as_array().context("指令列表无效")?;
        ensure!(list.len() <= 200, "指令过多");
        for p in list {
            keys(p, "id name description content mode encoding ending")?;
            draft(p)?
        }
    }
    Ok(c)
}
pub(super) fn export(s: &Shared, o: &V, path: &Path) -> Result<usize> {
    let scope = strval(o, "scope");
    let fmt = strval(o, "format");
    ensure!(
        matches!(scope, "all" | "cache" | "visible") && matches!(fmt, "txt" | "json" | "jsonl"),
        "导出设置无效"
    );
    let ids: HashSet<_> = o["ids"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(V::as_u64)
        .collect();
    let (meta, pending, names, rows) = {
        let mut x = s.lock().unwrap();
        x.check_log();
        let names = x.index.lock().unwrap().files.clone();
        ensure!(!names.iter().any(|f| f == path), "不可覆盖当前会话日志");
        let pending = if scope == "all" {
            x.journal.as_ref().map(|j| j.barrier()).transpose()?
        } else {
            None
        };
        let skip = if scope == "all" {
            0
        } else {
            x.history.len() - x.cache
        };
        let rows = x
            .history
            .iter()
            .skip(skip)
            .filter(|r| scope != "visible" || ids.contains(&r.seq))
            .cloned()
            .collect::<Vec<_>>();
        (
            json!({"type":"metadata","version":env!("CARGO_PKG_VERSION"),"session":x.snapshot(),"scope":scope}),
            pending,
            names,
            rows,
        )
    };
    let files = if let Some(rx) = pending {
        rx.recv()??
    } else if scope == "all" {
        journal::segments(&names)?
    } else {
        vec![]
    };
    ensure!(
        !files.iter().any(|(p, _)| p == path),
        "不可覆盖当前会话日志"
    );
    let mut f = tempfile::NamedTempFile::new_in(path.parent().context("无效路径")?)?;
    let mut w = BufWriter::new(&mut f);
    match fmt {
        "json" => writeln!(
            w,
            "{},\"records\":[",
            meta.to_string().strip_suffix('}').unwrap()
        )?,
        "jsonl" => writeln!(w, "{meta}")?,
        _ => writeln!(
            w,
            "# 串口助手 · {} · 内存淘汰 {} 条",
            meta["session"]["path"], meta["session"]["historyTrimmed"]
        )?,
    }
    let mut count = 0;
    let mut emit = |r: &Record| -> Result<()> {
        match fmt {
            "txt" => {
                let text = if !r.text.is_empty() {
                    r.text.clone()
                } else if o["encoding"] == "gbk" {
                    encoding_rs::GBK.decode(&r.data_base64).0.into_owned()
                } else {
                    String::from_utf8_lossy(&r.data_base64).into_owned()
                };
                writeln!(
                    w,
                    "{}  {}  {}",
                    r.time,
                    r.direction,
                    text.replace('\0', "␀")
                )?
            }
            _ => {
                if fmt == "json" && count > 0 {
                    write!(w, ",")?
                }
                serde_json::to_writer(&mut w, r)?;
                writeln!(w)?
            }
        }
        count += 1;
        Ok(())
    };
    let mut mem = rows.iter().peekable();
    for (file, len) in files {
        for line in BufReader::new(File::open(file)?.take(len)).lines() {
            let r: Record = serde_json::from_str(&line?)?;
            while mem.peek().is_some_and(|m| m.seq < r.seq) {
                emit(mem.next().unwrap())?
            }
            if mem.peek().is_some_and(|m| m.seq == r.seq) {
                mem.next();
            }
            emit(&r)?
        }
    }
    for r in mem {
        emit(r)?
    }
    ensure!(count > 0, "没有可导出的记录");
    if fmt == "json" {
        writeln!(w, "]}}")?
    }
    w.flush()?;
    drop(w);
    f.as_file().sync_all()?;
    f.persist(path)?;
    Ok(count)
}
