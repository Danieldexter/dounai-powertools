//! 本地轻量意图检测：给桌宠用的「夸奖 / 感谢 / 打招呼 / 被批评 / 提问 / 大笑 / 唱跳篮球」七类短句识别。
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
    Laugh,
    Basketball,
}

impl PetIntentKind {
    pub fn as_str(self) -> &'static str {
        match self {
            PetIntentKind::Praise => "praise",
            PetIntentKind::Thanks => "thanks",
            PetIntentKind::Greet => "greet",
            PetIntentKind::Scold => "scold",
            PetIntentKind::Question => "question",
            PetIntentKind::Laugh => "laugh",
            PetIntentKind::Basketball => "basketball",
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

/// 把文本拆成 ASCII 单词序列（连续字母/数字为一段，其余字符作分隔符）。
/// 英文词表按整词比对，避免 `dumb` 命中 `breadcrumb`、`awful` 命中 `lawful`、`fool` 命中 `foolproof`。
fn ascii_words(low_raw: &str) -> Vec<&str> {
    low_raw
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect()
}

fn has_word(words: &[&str], w: &str) -> bool {
    words.iter().any(|x| *x == w)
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

fn scold_score(compact_s: &str, chars: &[char], low_raw: &str) -> i32 {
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

    // 英文常见吐槽（需带 you 或不含工作名词）；按 ASCII 整词边界匹配，不再用去空格后的子串
    let words = ascii_words(low_raw);
    const EN_INSULT: &[&str] = &["stupid", "idiot", "dumb", "useless", "moron", "loser", "fool", "rubbish", "terrible", "awful"];
    if EN_INSULT.iter().any(|w| has_word(&words, w)) && (has_word(&words, "you") || !work) {
        score += 3;
    }
    if has_word(&words, "shutup") || words.windows(2).any(|p| p[0] == "shut" && p[1] == "up") {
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

fn praise_score(compact_s: &str, chars: &[char], low_raw: &str) -> i32 {
    // 反问/质疑能力（“你厉害吗？”“你行不行”）不算夸奖
    if has_any(compact_s, &["厉害吗", "牛吗", "棒吗", "聪明吗", "厉害不厉害", "牛不牛", "行不行"]) {
        return 0;
    }
    // 带明确工作指令的消息（“写得不错，但这里改一下”）按工作沟通处理，不抢戏
    if has_work_verb(compact_s) {
        return 0;
    }
    const STRONG: &[&str] = &[
        "好厉害", "太厉害", "真厉害", "很厉害", "厉害", "太棒了", "真棒", "好棒", "很棒", "棒极了", "太牛了",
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
    // 英文夸奖：单字按 ASCII 整词边界匹配（避免 "perfectly" 之类子串误判），连写短语仍按去空格形式匹配
    const EN_WORDS: &[&str] = &["awesome", "amazing", "brilliant", "genius", "perfect"];
    let words = ascii_words(low_raw);
    if EN_WORDS.iter().any(|w| has_word(&words, w)) {
        s += 3;
    }
    const EN_PHRASES: &[&str] = &["greatjob", "goodjob", "welldone", "youarethebest", "socool", "verynice", "nicework"];
    if EN_PHRASES.iter().any(|w| compact_s.contains(w)) {
        s += 3;
    }
    s
}

/// 大笑短句：哈哈 / 笑死 / 笑哭表情 / lol 等。长需求、带工作名词或工作动词的消息一律不触发（宁可漏判）。
fn laugh_score(compact_s: &str, low_raw: &str) -> i32 {
    if compact_s.chars().count() > 24 || has_work_verb(compact_s) || has_work_noun(compact_s) {
        return 0;
    }
    let mut s = 0;
    if compact_s.contains("哈哈") {
        s += 3;
    }
    const MILD: &[&str] = &[
        "笑死", "笑不活", "笑喷", "笑抽", "绷不住", "蚌埠住", "太好笑", "好搞笑", "逗死我", "乐死我", "笑出眼泪",
        "笑出鹅叫", "笑的肚子疼", "笑得肚子疼", "嘿嘿", "嘻嘻",
    ];
    if has_any(compact_s, MILD) {
        s += 3;
    }
    if compact_s.contains('🤣') || compact_s.contains('😂') {
        s += 2;
    }
    let words = ascii_words(low_raw);
    const EN_LAUGH: &[&str] = &["lol", "lmao", "lmfao", "rofl", "haha", "hahaha", "hahahaha", "hehe", "xd"];
    if EN_LAUGH.iter().any(|w| has_word(&words, w))
        || words.iter().any(|w| w.len() >= 4 && w.chars().all(|c| c == 'h' || c == 'a'))
    {
        s += 3;
    }
    s
}

/// 唱跳篮球短句：篮球 / 运球 / 唱跳 rap / ikun / 鸡你太美 / 练习时长两年半 等。
/// 长需求、带工作名词或工作动词的消息一律不触发（宁可漏判，也不抢工作指令的戏）。
fn basketball_score(compact_s: &str, low_raw: &str) -> i32 {
    if compact_s.chars().count() > 24 || has_work_verb(compact_s) || has_work_noun(compact_s) {
        return 0;
    }
    const STRONG: &[&str] = &[
        "打篮球", "唱跳rap", "唱跳篮球", "鸡你太美", "只因你太美", "练习时长两年半", "两年半", "铁山靠",
        "爱坤", "ikun", "坤坤", "蔡徐坤", "胯下运球", "花式运球", "篮球舞", "拍篮球", "运球",
    ];
    let mut s = 0;
    if has_any(compact_s, STRONG) {
        s += 3;
    }
    if compact_s.contains("篮球") {
        s += 2;
    }
    // 「唱、跳、rap、篮球」这类带顿号 / 空格的写法：三个元素都出现才算唱跳篮球
    if compact_s.contains('唱') && compact_s.contains('跳') && compact_s.contains("rap") {
        s += 3;
    }
    let words = ascii_words(low_raw);
    if has_word(&words, "ikun") || has_word(&words, "kun") || has_word(&words, "cxk") {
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

    let low_raw = text.to_ascii_lowercase();
    let scold = scold_score(&compact_s, &chars, &low_raw);
    let thanks = thanks_score(&compact_s);
    let praise = praise_score(&compact_s, &chars, &low_raw);
    let greet = is_greet(&compact_s);
    let question = is_question(&compact_s);
    let laugh = laugh_score(&compact_s, &low_raw);
    let basketball = basketball_score(&compact_s, &low_raw);

    // 优先级：批评 > 感谢 > 夸奖 > 大笑 > 唱跳篮球 > 打招呼 > 提问
    if scold >= 3 && scold >= praise && scold >= thanks {
        return Some((PetIntentKind::Scold.as_str(), (0.62 + 0.07 * scold as f64).min(0.96)));
    }
    if thanks >= 2 && thanks >= praise {
        return Some((PetIntentKind::Thanks.as_str(), (0.72 + 0.05 * thanks as f64).min(0.95)));
    }
    if praise >= 2 {
        return Some((PetIntentKind::Praise.as_str(), (0.62 + 0.05 * praise as f64).min(0.95)));
    }
    if laugh >= 2 {
        return Some((PetIntentKind::Laugh.as_str(), (0.72 + 0.05 * laugh as f64).min(0.95)));
    }
    if basketball >= 2 {
        return Some((PetIntentKind::Basketball.as_str(), (0.72 + 0.05 * basketball as f64).min(0.95)));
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

    #[test]
    fn english_word_boundary_no_false_scold() {
        // 英文词表按整词匹配：包含 dumb / awful / fool 的长单词不应命中「被批评」
        assert_eq!(kind("breadcrumb"), None);
        assert_eq!(kind("lawful"), None);
        assert_eq!(kind("foolproof"), None);
        // 真正的英文吐槽仍能命中
        assert_eq!(kind("You are dumb"), Some("scold"));
        assert_eq!(kind("you fool!"), Some("scold"));
        assert_eq!(kind("shut up"), Some("scold"));
        assert_eq!(kind("this is awful"), Some("scold"));
        // 英文夸奖按整词匹配
        assert_eq!(kind("Perfect!"), Some("praise"));
        assert_eq!(kind("perfectly fine"), None);
    }

    #[test]
    fn single_char_bang_no_longer_false_praise() {
        // 单字「棒」已从词表移除，只保留 好棒 / 真棒 / 太棒了 / 很棒 等组合
        assert_eq!(kind("画个棒状图"), None);
        assert_eq!(kind("帮我画个棒状图"), None);
        assert_eq!(kind("棒"), None);
        assert_eq!(kind("好棒"), Some("praise"));
        assert_eq!(kind("真棒"), Some("praise"));
        assert_eq!(kind("太棒了"), Some("praise"));
        assert_eq!(kind("很棒"), Some("praise"));
    }

    #[test]
    fn laugh_phrases() {
        assert_eq!(kind("哈哈哈"), Some("laugh"));
        assert_eq!(kind("哈哈哈哈笑死我了"), Some("laugh"));
        assert_eq!(kind("笑不活了哈哈哈"), Some("laugh"));
        assert_eq!(kind("绷不住了"), Some("laugh"));
        assert_eq!(kind("🤣🤣"), Some("laugh"));
        assert_eq!(kind("lol"), Some("laugh"));
        assert_eq!(kind("hahahaha"), Some("laugh"));
        assert_eq!(kind("Hehe!"), Some("laugh"));
        // 工作指令 / 含工作名词里出现「哈哈」不误判
        assert_eq!(kind("帮我改一下哈哈镜页面的样式"), None);
        assert_eq!(kind("哈哈哈哈这个接口又报错了"), None);
        // 夸奖 / 感谢优先于大笑
        assert_eq!(kind("哈哈哈你太棒了"), Some("praise"));
        assert_eq!(kind("哈哈哈谢谢你"), Some("thanks"));
        // 普通提问不误判为大笑
        assert_eq!(kind("今天天气怎么样？"), Some("question"));
    }

    #[test]
    fn basketball_phrases() {
        assert_eq!(kind("打篮球"), Some("basketball"));
        assert_eq!(kind("来段唱跳rap篮球"), Some("basketball"));
        assert_eq!(kind("唱、跳、rap、篮球"), Some("basketball"));
        assert_eq!(kind("鸡你太美"), Some("basketball"));
        assert_eq!(kind("只因你太美"), Some("basketball"));
        assert_eq!(kind("练习时长两年半"), Some("basketball"));
        assert_eq!(kind("ikun!"), Some("basketball"));
        assert_eq!(kind("cxk 打篮球"), Some("basketball"));
        assert_eq!(kind("蔡徐坤"), Some("basketball"));
        // 工作指令 / 含工作名词里出现「篮球」不误判
        assert_eq!(kind("帮我写一个篮球计分页面"), None);
        assert_eq!(kind("这个篮球游戏的代码有个bug"), None);
        // 大笑优先于篮球；普通提问仍走提问
        assert_eq!(kind("哈哈哈 鸡你太美"), Some("laugh"));
        assert_eq!(kind("今天天气怎么样？"), Some("question"));
    }
}