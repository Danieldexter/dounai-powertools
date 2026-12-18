//! 本地轻量意图检测：给桌宠用的「夸奖 / 感谢 / 打招呼 / 被批评 / 提问」五类短句识别。
//!
//! 设计原则：纯本地规则、零网络、零依赖；只做粗粒度情绪触发，不做语义理解；
//! 宁可漏判也不误判（长需求、代码、工作请求、否定句一律不触发）。

const MAX_CHARS: usize = 140;
const WORK_NOUNS: &[&str] = &[
    "代码", "接口", "页面", "数据", "模型", "脚本", "构建", "部署", "测试", "文件", "函数", "项目", "公式",
    "程序", "服务器", "请求", "样式", "布局", "表格", "文档", "组件", "数据库", "报错", "日志", "终端",
    "bug", "api", "css", "html", "sql", "json", "git", "npm", "cargo", "python", "rust", "typescript",
];
const WORK_VERBS: &[&str] = &[
    "帮我", "帮忙", "请", "写", "改", "修", "生成", "实现", "检查", "分析", "看看", "打开", "删除", "构建",
    "提交", "部署", "安装", "调试", "排查", "优化", "重构", "总结", "翻译", "导出", "配置", "运行", "测试",
    "搜索", "查一下", "做一个", "加一个", "去掉", "换成", "更新", "上传", "下载", "编译", "打包",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PetIntentKind {
    Praise,
    Thanks,
    Greet,
    Scold,
    Question,
}

impl PetIntentKind {
    pub fn as_str(self) -> &'static str {
        match self {
            PetIntentKind::Praise => "praise",
            PetIntentKind::Thanks => "thanks",
            PetIntentKind::Greet => "greet",
            PetIntentKind::Scold => "scold",
            PetIntentKind::Question => "question",
        }
    }
}

fn compact(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, '\u{200b}' | '\u{200c}' | '\u{200d}' | '\u{feff}'))
        .collect()
}

fn strip_tail(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || "，,。.!！~～、;；:：".contains(c))
}

fn has_any(s: &str, words: &[&str]) -> bool {
    words.iter().any(|w| s.contains(w))
}

fn has_work_noun(s: &str) -> bool {
    has_any(s, WORK_NOUNS)
}

fn has_work_verb(s: &str) -> bool {
    has_any(s, WORK_VERBS)
}

fn preceded_negation(chars: &[char], idx: usize) -> bool {
    let lo = idx.saturating_sub(4);
    let pre: String = chars[lo..idx].iter().collect();
    ["不", "没", "未", "别", "非", "哪有", "哪里", "谈不上", "不算", "差点", "没那么", "并不是", "才不"]
        .iter()
        .any(|n| pre.contains(n))
}

fn find_char_seq(hay: &[char], needle: &[char]) -> Option<usize> {
    if needle.is_empty() || hay.len() < needle.len() {
        return None;
    }
    (0..=hay.len() - needle.len()).find(|&i| hay[i..i + needle.len()] == *needle)
}

fn scold_score(compact_s: &str, chars: &[char]) -> i32 {
    let work = has_work_noun(compact_s);
    let has_you = compact_s.contains('你') || compact_s.contains('您');
    // 带工作名词但没有指向「你」的抱怨（“这个垃圾接口又报错了”）不当作骂桌宠
    if work && !has_you {
        return 0;
    }
    let len = chars.len();
    let mut score = 0i32;

    const STRONG: &[&str] = &[
        "傻逼", "傻b", "煞笔", "白痴", "弱智", "智障", "脑残", "废物", "饭桶", "蠢货", "蠢蛋", "笨蛋", "猪头",
        "猪脑子", "狗屎", "狗东西", "王八蛋", "滚蛋", "滚开", "闭嘴", "你有病", "有毛病", "没脑子", "脑子有坑",
        "脑子进水", "蠢死了", "笨死了", "没用的东西", "真没用", "真垃圾", "太垃圾", "真蠢", "太蠢", "真笨",
        "太笨", "真傻", "太傻", "真差劲", "太差劲", "差劲死了", "垃圾玩意", "什么玩意", "搞什么鬼", "服了你了",
        "对你很失望", "你真让我失望", "对你太失望", "说了多少遍", "听不懂人话", "听不懂吗", "你行不行", "你能行吗",
    ];
    for w in STRONG {
        let wc: Vec<char> = w.chars().collect();
        let mut from = 0usize;
        while from < chars.len() {
            let Some(rel) = find_char_seq(&chars[from..], &wc) else { break };
            let i = from + rel;
            if !preceded_negation(chars, i) {
                score += 4;
            }
            from = i + wc.len();
        }
    }

    const MILD: &[&str] = &[
        "笨", "蠢", "傻", "菜", "差劲", "很差", "太差", "真差", "好差", "没用", "废物", "垃圾", "烂", "不靠谱",
        "不行", "错了", "搞什么", "什么玩意", "失望", "丢人", "猪", "不争气",
    ];
    for w in MILD {
        let wc: Vec<char> = w.chars().collect();
        let mut i = 0usize;
        while i + wc.len() <= chars.len() {
            if chars[i..i + wc.len()] == wc[..] {
                if !preceded_negation(chars, i) {
                    let pre: String = chars[i.saturating_sub(10)..i].iter().collect();
                    let post_end = (i + wc.len() + 4).min(len);
                    let post: String = chars[i + wc.len()..post_end].iter().collect();
                    if pre.contains('你') || pre.contains('您') || post.contains('你') || post.contains('您') {
                        score += 3;
                    } else if !work && len <= 10 {
                        score += 1;
                    }
                }
                i += wc.len();
            } else {
                i += 1;
            }
        }
    }

    // 单独一句「垃圾」「笨蛋」「太烂了」：很短且不含工作名词时也算骂桌宠
    if !work && len <= 12 {
        const BARE: &[&str] = &["垃圾", "废物", "蠢货", "笨蛋", "白痴", "弱智", "智障", "饭桶", "烂透了", "太烂了", "真烂", "真菜", "好菜"];
        if BARE.iter().any(|w| compact_s.contains(w)) {
            score += 3;
        }
        if compact_s == "又错了" || compact_s == "错了" || compact_s == "搞什么" || compact_s == "怎么回事" {
            score += 2;
        }
    }

    // 英文常见吐槽（需带 you 或不含工作名词）；compact 已去掉空格，直接按子串匹配
    let low = compact_s.to_ascii_lowercase();
    const EN_INSULT: &[&str] = &["stupid", "idiot", "dumb", "useless", "moron", "loser", "fool", "rubbish", "terrible", "awful"];
    if EN_INSULT.iter().any(|w| low.contains(w)) && (low.contains("you") || !work) {
        score += 3;
    }
    if low.contains("shutup") {
        score += 3;
    }
    score
}

fn thanks_score(compact_s: &str) -> i32 {
    const STRONG: &[&str] = &["谢谢", "感谢", "多谢", "谢啦", "谢了", "thankyou", "thanks", "thank", "thx", "appreciate"];
    const MILD: &[&str] = &["辛苦了", "辛苦啦", "麻烦你了", "麻烦啦", "感恩", "太好了"];
    let mut s = 0;
    if has_any(compact_s, STRONG) {
        s += 3;
    }
    if has_any(compact_s, MILD) {
        s += 2;
    }
    s
}

fn praise_score(compact_s: &str, chars: &[char]) -> i32 {
    // 反问/质疑能力（“你厉害吗？”“你行不行”）不算夸奖
    if has_any(compact_s, &["厉害吗", "牛吗", "棒吗", "聪明吗", "厉害不厉害", "牛不牛", "行不行"]) {
        return 0;
    }
    // 带明确工作指令的消息（“写得不错，但这里改一下”）按工作沟通处理，不抢戏
    if has_work_verb(compact_s) {
        return 0;
    }
    const STRONG: &[&str] = &[
        "好厉害", "太厉害", "真厉害", "很厉害", "厉害", "太棒了", "真棒", "好棒", "很棒", "棒极了", "棒", "太牛了",
        "真牛", "好牛", "牛逼", "牛b", "牛啊", "太强了", "好强", "真强", "很强", "优秀", "给力", "靠谱", "聪明",
        "天才", "绝了", "完美", "无敌", "666", "专业", "高效", "爱了", "真乖", "好乖", "干得好", "做得好", "好样的",
        "太可爱了", "好可爱", "真可爱", "可爱", "太赞了", "点赞", "太神了", "神了", "太稳了", "牛牛的", "好样的",
    ];
    const MILD: &[&str] = &["不错", "可以啊", "太好了", "真不错", "挺好", "好用", "真好用", "很赞", "棒棒"];
    let mut s = 0;
    for w in STRONG {
        let wc: Vec<char> = w.chars().collect();
        let mut from = 0;
        while from < chars.len() {
            let Some(rel) = find_char_seq(&chars[from..], &wc) else { break };
            let i = from + rel;
            if !preceded_negation(chars, i) {
                s += 3;
            }
            from = i + wc.len();
        }
    }
    for w in MILD {
        let wc: Vec<char> = w.chars().collect();
        let mut from = 0;
        while from < chars.len() {
            let Some(rel) = find_char_seq(&chars[from..], &wc) else { break };
            let i = from + rel;
            if !preceded_negation(chars, i) {
                s += 2;
            }
            from = i + wc.len();
        }
    }
    // 英文夸奖
    const EN_PHRASES: &[&str] = &["awesome", "amazing", "greatjob", "goodjob", "welldone", "brilliant", "genius", "perfect", "youarethebest", "socool", "verynice", "nicework"];
    if EN_PHRASES.iter().any(|w| compact_s.contains(w)) {
        s += 3;
    }
    s
}

fn is_greet(compact_s: &str) -> bool {
    let s = strip_tail(compact_s);
    if s.is_empty() || s.chars().count() > 10 {
        return false;
    }
    const GREETS: &[&str] = &[
        "你好", "您好", "你好呀", "你好啊", "嗨", "嗨嗨", "哈喽", "哈啰", "早上好", "早安", "上午好", "中午好",
        "下午好", "晚上好", "晚安", "在吗", "在不在", "在嘛", "hi", "hello", "hey", "yo", "早上好呀", "晚上好呀",
    ];
    if GREETS.iter().any(|g| s == *g) {
        return true;
    }
    // 「你好呀」「你好哇」之类，允许后缀语气词
    ["你好", "您好", "哈喽", "嗨", "hi", "hello"].iter().any(|g| {
        s.starts_with(g) && s.chars().count() <= g.chars().count() + 2 && !has_work_verb(s)
    })
}

fn is_question(compact_s: &str) -> bool {
    let s = strip_tail(compact_s);
    if s.is_empty() || s.chars().count() > 30 {
        return false;
    }
    if has_work_verb(compact_s) || has_work_noun(compact_s) {
        return false;
    }
    let has_qmark = compact_s.ends_with('?') || compact_s.ends_with('？');
    let has_qword = has_any(
        compact_s,
        &["为什么", "为啥", "怎么", "如何", "能不能", "可不可以", "是不是", "对不对", "有没有", "多少", "哪里", "哪个", "什么", "吗", "呢", "?", "？"],
    );
    has_qmark || has_qword
}

/// 检测一条用户消息是否命中桌宠互动意图。返回 (kind, confidence)。
pub fn classify(raw: &str) -> Option<(&'static str, f64)> {
    let text = raw.trim();
    if text.is_empty() {
        return None;
    }
    let n_chars = text.chars().count();
    if n_chars > MAX_CHARS {
        return None;
    }
    let lower = text.to_lowercase();
    // 跳过代码块 / 系统注入 / 工具消息 / 路径行
    if text.contains("```")
        || lower.contains("<system")
        || lower.contains("system-reminder")
        || lower.contains("[tool_calls]")
        || lower.contains("tool_result")
        || lower.starts_with("#!")
        || text.lines().count() > 6
    {
        return None;
    }
    // 纯路径 / URL 当作工作内容
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return None;
    }
    let compact_s = compact(text);
    if compact_s.is_empty() {
        return None;
    }
    let chars: Vec<char> = compact_s.chars().collect();

    let scold = scold_score(&compact_s, &chars);
    let thanks = thanks_score(&compact_s);
    let praise = praise_score(&compact_s, &chars);
    let greet = is_greet(&compact_s);
    let question = is_question(&compact_s);

    // 优先级：批评 > 感谢 > 夸奖 > 打招呼 > 提问
    if scold >= 3 && scold >= praise && scold >= thanks {
        return Some((PetIntentKind::Scold.as_str(), (0.62 + 0.07 * scold as f64).min(0.96)));
    }
    if thanks >= 2 && thanks >= praise {
        return Some((PetIntentKind::Thanks.as_str(), (0.72 + 0.05 * thanks as f64).min(0.95)));
    }
    if praise >= 2 {
        return Some((PetIntentKind::Praise.as_str(), (0.62 + 0.05 * praise as f64).min(0.95)));
    }
    if greet {
        return Some((PetIntentKind::Greet.as_str(), 0.86));
    }
    if question {
        return Some((PetIntentKind::Question.as_str(), 0.68));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kind(s: &str) -> Option<&'static str> {
        classify(s).map(|(k, _)| k)
    }

    #[test]
    fn praise_and_thanks() {
        assert_eq!(kind("你好厉害呀"), Some("praise"));
        assert_eq!(kind("太棒了，真聪明！"), Some("praise"));
        assert_eq!(kind("谢谢你"), Some("thanks"));
        assert_eq!(kind("感谢大佬，辛苦了"), Some("thanks"));
        assert_eq!(kind("Thank you so much!"), Some("thanks"));
        assert_eq!(kind("Awesome, good job!"), Some("praise"));
    }

    #[test]
    fn scold_directed() {
        assert_eq!(kind("你真笨"), Some("scold"));
        assert_eq!(kind("你怎么这么差劲"), Some("scold"));
        assert_eq!(kind("笨蛋"), Some("scold"));
        assert_eq!(kind("垃圾"), Some("scold"));
        assert_eq!(kind("滚开，闭嘴"), Some("scold"));
        assert_eq!(kind("You are stupid"), Some("scold"));
    }

    #[test]
    fn work_complaints_do_not_trigger() {
        assert_eq!(kind("这个垃圾接口又报错了"), None);
        assert_eq!(kind("帮我看看为什么报错？"), None);
        assert_eq!(kind("请修复这个 bug，谢谢"), Some("thanks"));
        assert_eq!(kind("为什么这个函数这么烂"), None);
    }

    #[test]
    fn negation_and_questions() {
        assert_eq!(kind("你不厉害"), None);
        assert_eq!(kind("一点都不棒"), None);
        assert_eq!(kind("你厉害吗？"), Some("question"));
        assert_eq!(kind("为什么？"), Some("question"));
        assert_eq!(kind("今天天气怎么样？"), Some("question"));
        assert_eq!(kind("你写得不错，但这里改一下"), None);
    }

    #[test]
    fn greet_and_limits() {
        assert_eq!(kind("你好"), Some("greet"));
        assert_eq!(kind("早上好呀！"), Some("greet"));
        assert_eq!(kind("你好，帮我写个脚本"), None);
        assert_eq!(kind("```\n谢谢\n```"), None);
        assert_eq!(kind(&"谢谢".repeat(80)), None);
        assert_eq!(kind("谢谢你，但是你真笨"), Some("scold"));
    }
}