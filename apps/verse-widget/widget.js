// 오늘의 말씀 — 개역한글(한글)과 World English Bible(영어), 둘 다 저작권이 없는 번역본입니다.
const settingsOf = ctx => ctx.settings ?? Object.fromEntries(Object.entries(widget.settings).map(([key, s]) => [key, s.default]));
const FULL = { maxWidth: "infinity", maxHeight: "infinity" };
const DAY = 86400000;
const dayAt = (year, month, day) => Date.UTC(year, month - 1, day) / DAY;
const FORMATS = new Map(), formatOf = (locale, options) => { const key = locale + JSON.stringify(options); if (!FORMATS.has(key)) FORMATS.set(key, new Intl.DateTimeFormat(locale, options)); return FORMATS.get(key); };
const dayOf = (when, zone) => {
  if (typeof when === "string" && /^\d{4}-\d{2}-\d{2}([T ][\d:.]+)?$/.test(when)) return dayAt(+when.slice(0, 4), +when.slice(5, 7), +when.slice(8, 10));
  if (typeof when === "number" && Math.abs(when) < 1e7) return when;
  const date = new Date(typeof when === "number" && when >= 1e9 && when < 4e9 ? when * 1000 : when ?? NaN), p = {};
  if (isNaN(date)) return NaN;
  for (const { type, value } of formatOf("en-US", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(date)) p[type] = +value;
  return dayAt(p.year, p.month, p.day);
};
const sayDay = (day, locale, options = { weekday: "short", month: "short", day: "numeric" }) => formatOf(locale, { ...options, timeZone: "UTC" }).format(new Date(day * DAY));
const midnights = (now, n = 3) => Array.from({ length: n }, (_, i) => { const d = new Date(now); return { at: new Date(d.getFullYear(), d.getMonth(), d.getDate() + i + 1).getTime() + 1000, state: {} }; });
const system = ({ ground, well, ink, gray, accent, muted }) => {
  const t = (s, font, weight, o = {}) => Text(String(s), { font, weight, color: ink, lineLimit: 1, ...o }), pill = (label, color, { icon, font = 15, ...o }) => HStack({ spacing: 6, clip: "capsule", ...o }, icon ? Icon(icon, { font: 17, weight: "semibold", color }) : null, t(label, font, "semibold", { color, padding: { trailing: icon ? 4 : 0 } }));
  return { ground, well, ink, gray, accent, muted, t, second: (s, font = 15, o = {}) => t(s, font, "regular", { color: gray, ...o }),
    quiet: (label, action, args, o) => Button({ action, args, hidden: o?.hidden }, pill(label, ink, { height: 32, padding: { horizontal: 12 }, border: { color: { color: ink, opacity: 0.2 }, width: 1 }, ...o, hidden: undefined })),
    root: { containerBackground: { linear: [ground, ground] }, tint: accent, color: ink, lineGap: 3, padding: 4, ...FULL } }; };
const P = (light, dark) => ({ light, dark }), LEFT = { maxWidth: "infinity", frameAlign: "leading" };
const NAVY = P("#1B2A4B", "#E8ECF5");
const { t, second, quiet, root } = system({ ground: P("#FFFFFF", "#16181D"), well: P("#F3F4F6", "#23262D"), ink: P("#1F2937", "#F1F2F4"), gray: P("#1F2937B3", "#F1F2F4B3"), accent: NAVY, muted: P("#1F29379E", "#F1F2F48C") });
// 주제 4가지: 이름, 영어, 탭 색(흰 글씨가 잘 읽히는 진한 색)
const THEMES = [["동기부여", "Motivation", "#2B4C8C", "book-open"], ["위로", "Comfort", "#2E6B66", "heart"], ["용기", "Courage", "#9C3B3B", "flag"], ["힘내기", "Strength", "#3D6B2F", "sun-horizon"]];
const CHOICES = ["전체", "동기부여", "위로", "용기", "힘내기"];
const V = [
  [0, "잠 16:3", "너의 행사를 여호와께 맡기라 그리하면 너의 경영하는 것이 이루리라", "Commit your deeds to the LORD, and your plans shall succeed."],
  [1, "마 11:28", "수고하고 무거운 짐진 자들아 다 내게로 오라 내가 너희를 쉬게 하리라", "Come to me, all you who labor and are heavily burdened, and I will give you rest."],
  [2, "시 27:14", "너는 여호와를 바랄지어다 강하고 담대하며 여호와를 바랄지어다", "Wait for the LORD. Be strong, and let your heart take courage. Yes, wait for the LORD."],
  [3, "사 40:29", "피곤한 자에게는 능력을 주시며 무능한 자에게는 힘을 더하시나니", "He gives power to the weak. He increases the strength of him who has no might."],
  [0, "시 37:4", "또 여호와를 기뻐하라 저가 네 마음의 소원을 이루어 주시리로다", "Also delight yourself in the LORD, and he will give you the desires of your heart."],
  [1, "시 147:3", "상심한 자를 고치시며 저희 상처를 싸매시는도다", "He heals the broken in heart, and binds up their wounds."],
  [2, "시 56:3", "내가 두려워하는 날에는 주를 의지하리이다", "When I am afraid, I will put my trust in you."],
  [3, "빌 4:13", "내게 능력 주시는 자 안에서 내가 모든 것을 할 수 있느니라", "I can do all things through Christ, who strengthens me."],
  [0, "시 37:5", "너의 길을 여호와께 맡기라 저를 의지하면 저가 이루시고", "Commit your way to the LORD. Trust also in him, and he will do this"],
  [1, "시 23:1", "여호와는 나의 목자시니 내가 부족함이 없으리로다", "The LORD is my shepherd: I shall lack nothing."],
  [2, "시 118:6", "여호와는 내 편이시라 내게 두려움이 없나니 사람이 내게 어찌할꼬", "The LORD is on my side. I will not be afraid. What can man do to me?"],
  [3, "시 18:32", "이 하나님이 힘으로 내게 띠 띠우시며 내 길을 완전케 하시며", "the God who arms me with strength, and makes my way perfect?"],
  [0, "골 3:23", "무슨 일을 하든지 마음을 다하여 주께 하듯 하고 사람에게 하듯 하지 말라", "And whatever you do, work heartily, as for the Lord, and not for men"],
  [1, "시 23:2", "그가 나를 푸른 초장에 누이시며 쉴만한 물 가으로 인도하시는도다", "He makes me lie down in green pastures. He leads me beside still waters."],
  [2, "시 46:1", "하나님은 우리의 피난처시요 힘이시니 환난 중에 만날 큰 도움이시라", "God is our refuge and strength, a very present help in trouble."],
  [3, "시 84:5", "주께 힘을 얻고 그 마음에 시온의 대로가 있는 자는 복이 있나이다", "Blessed are those whose strength is in you; who have set their hearts on a pilgrimage."],
  [0, "잠 3:5", "너는 마음을 다하여 여호와를 의뢰하고 네 명철을 의지하지 말라", "Trust in the LORD with all your heart, and don’t lean on your own understanding."],
  [1, "벧전 5:7", "너희 염려를 다 주께 맡겨 버리라 이는 저가 너희를 권고하심이니라", "casting all your worries on him, because he cares for you."],
  [2, "잠 28:1", "악인은 쫓아 오는 자가 없어도 도망하나 의인은 사자 같이 담대하니라", "The wicked flee when no one pursues; but the righteous are as bold as a lion."],
  [3, "시 84:7", "저희는 힘을 얻고 더 얻어 나아가 시온에서 하나님 앞에 각기 나타나리이다", "They go from strength to strength. Everyone of them appears before God in Zion."],
  [0, "잠 3:6", "너는 범사에 그를 인정하라 그리하면 네 길을 지도하시리라", "In all your ways acknowledge him, and he will make your paths straight."],
  [1, "요 14:1", "너희는 마음에 근심하지 말라 하나님을 믿으니 또 나를 믿으라", "Don’t let your heart be troubled. Believe in God. Believe also in me."],
  [2, "시 31:24", "강하고 담대하라 여호와를 바라는 너희들아", "Be strong, and let your heart take courage, all you who hope in the LORD."],
  [3, "살후 3:13", "형제들아 너희는 선을 행하다가 낙심치 말라", "But you, brothers, don’t be weary in doing what is right."],
  [0, "사 43:18", "너희는 이전 일을 기억하지 말며 옛적 일을 생각하지 말라", "Don’t remember the former things, and don’t consider the things of old."],
  [1, "요 14:18", "내가 너희를 고아와 같이 버려두지 아니하고 너희에게로 오리라", "I will not leave you orphans. I will come to you."],
  [2, "고전 16:13", "깨어 믿음에 굳게 서서 남자답게 강건하여라", "Watch! Stand firm in the faith! Be courageous! Be strong!"],
  [3, "히 10:35", "그러므로 너희 담대함을 버리지 말라 이것이 큰 상을 얻느니라", "Therefore don’t throw away your boldness, which has a great reward."],
  [0, "시 90:12", "우리에게 우리 날 계수함을 가르치사 지혜의 마음을 얻게 하소서", "So teach us to count our days, that we may gain a heart of wisdom."],
  [1, "시 126:5", "눈물을 흘리며 씨를 뿌리는 자는 기쁨으로 거두리로다", "Those who sow in tears will reap in joy."],
  [2, "엡 6:10", "종말로 너희가 주 안에서와 그 힘의 능력으로 강건하여지고", "Finally, be strong in the Lord, and in the strength of his might."],
  [3, "약 1:2", "내 형제들아 너희가 여러 가지 시험을 만나거든 온전히 기쁘게 여기라", "Count it all joy, my brothers, when you fall into various temptations"],
  [0, "잠 4:25", "네 눈은 바로 보며 네 눈꺼풀은 네 앞을 곧게 살펴", "Let your eyes look straight ahead. Fix your gaze directly before you."],
  [1, "마 5:4", "애통하는 자는 복이 있나니 저희가 위로를 받을 것임이요", "Blessed are those who mourn, for they shall be comforted."],
  [2, "시 34:4", "내가 여호와께 구하매 내게 응답하시고 내 모든 두려움에서 나를 건지셨도다", "I sought the LORD, and he answered me, and delivered me from all my fears."],
  [3, "롬 5:3", "다만 이뿐 아니라 우리가 환난 중에도 즐거워하나니 이는 환난은 인내를,", "Not only this, but we also rejoice in our sufferings, knowing that suffering produces perseverance"],
  [0, "잠 12:24", "부지런한 자의 손은 사람을 다스리게 되어도 게으른 자는 부림을 받느니라", "The hands of the diligent ones shall rule, but laziness ends in slave labor."],
  [1, "사 40:1", "너희 하나님이 가라사대 너희는 위로하라 내 백성을 위로하라", "“Comfort, comfort my people,” says your God."],
  [2, "마 14:27", "예수께서 즉시 일러 가라사대 안심하라 내니 두려워 말라", "But immediately Jesus spoke to them, saying, “Cheer up! It is I! Don’t be afraid.”"],
  [3, "롬 5:4", "인내는 연단을, 연단은 소망을 이루는 줄 앎이로다", "and perseverance, proven character; and proven character, hope"],
  [0, "히 11:1", "믿음은 바라는 것들의 실상이요 보지 못하는 것들의 증거니", "Now faith is assurance of things hoped for, proof of things not seen."],
  [1, "사 49:16", "내가 너를 내 손바닥에 새겼고 너의 성벽이 항상 내 앞에 있나니", "Behold, I have engraved you on the palms of my hands. your walls are continually before me."],
  [2, "출 14:14", "여호와께서 너희를 위하여 싸우시리니 너희는 가만히 있을지니라", "The LORD will fight for you, and you shall be still."],
  [3, "롬 12:12", "소망 중에 즐거워하며 환난 중에 참으며 기도에 항상 힘쓰며", "rejoicing in hope; enduring in troubles; continuing steadfastly in prayer"],
  [0, "시 118:24", "이 날은 여호와의 정하신 것이라 이 날에 우리가 즐거워하고 기뻐하리로다", "This is the day that the LORD has made. We will rejoice and be glad in it!"],
  [1, "애 3:22", "여호와의 자비와 긍휼이 무궁하시므로 우리가 진멸되지 아니함이니이다", "It is because of the LORD’s loving kindnesses that we are not consumed, because his compassion doesn’t fail."],
  [2, "시 121:7", "여호와께 너를 지켜 모든 환난을 면케 하시며 또 네 영혼을 지키시리로다", "The LORD will keep you from all evil. He will keep your soul."],
  [3, "시 37:24", "저는 넘어지나 아주 엎드러지지 아니함은 여호와께서 손으로 붙드심이로다", "Though he stumble, he shall not fall, for the LORD holds him up with his hand."],
  [0, "욥 8:7", "네 시작은 미약하였으나 네 나중은 심히 창대하리라", "Though your beginning was small, yet your latter end would greatly increase."],
  [1, "애 3:23", "이것이 아침마다 새로우니 주의 성실이 크도소이다", "They are new every morning. Great is your faithfulness."],
  [2, "시 94:19", "내 속에 생각이 많을 때에 주의 위안이 내 영혼을 즐겁게 하시나이다", "In the multitude of my thoughts within me, your comforts delight my soul."],
  [3, "시 118:14", "여호와는 나의 능력과 찬송이시요 또 나의 구원이 되셨도다", "Yah is my strength and song. He has become my salvation."],
  [0, "롬 12:11", "부지런하여 게으르지 말고 열심을 품고 주를 섬기라", "not lagging in diligence; fervent in spirit; serving the Lord"],
  [1, "시 119:50", "이 말씀은 나의 곤란 중에 위로라 주의 말씀이 나를 살리셨음이니이다", "This is my comfort in my affliction, for your word has revived me."],
  [2, "시 3:6", "천만 인이 나를 둘러치려 하여도 나는 두려워 아니하리이다", "I will not be afraid of tens of thousands of people who have set themselves against me on every side."],
  [3, "대상 16:11", "여호와와 그 능력을 구할지어다 그 얼굴을 항상 구할지어다", "Seek the LORD and his strength. Seek his face forever more."],
  [0, "마 5:14", "너희는 세상의 빛이라 산 위에 있는 동네가 숨기우지 못할 것이요", "You are the light of the world. A city located on a hill can’t be hidden."],
  [1, "시 62:1", "나의 영혼이 잠잠히 하나님만 바람이여 나의 구원이 그에게서 나는도다", "My soul rests in God alone. My salvation is from him."],
  [2, "시 46:2", "그러므로 땅이 변하든지 산이 흔들려 바다 가운데 빠지든지", "Therefore we won’t be afraid, though the earth changes, though the mountains are shaken into the heart of the seas"],
  [3, "딤후 4:7", "내가 선한 싸움을 싸우고 나의 달려갈 길을 마치고 믿음을 지켰으니", "I have fought the good fight. I have finished the course. I have kept the faith."],
  [0, "잠 19:21", "사람의 마음에는 많은 계획이 있어도 오직 여호와의 뜻이 완전히 서리라", "There are many plans in a man’s heart, but the LORD’s counsel will prevail."],
  [1, "시 62:5", "나의 영혼아 잠잠히 하나님만 바라라 대저 나의 소망이 저로 좇아 나는도다", "My soul, wait in silence for God alone, for my expectation is from him."],
  [2, "시 91:5", "너는 밤에 놀램과 낮에 흐르는 살과", "You shall not be afraid of the terror by night, nor of the arrow that flies by day"],
  [3, "사 40:30", "소년이라도 피곤하며 곤비하며 장정이라도 넘어지며 자빠지되", "Even the youths faint and get weary, and the young men utterly fall"],
  [0, "시 119:105", "주의 말씀은 내 발에 등이요 내 길에 빛이니이다", "Your word is a lamp to my feet, and a light for my path."],
  [1, "시 9:9", "여호와는 또 압제를 당하는 자의 산성이시요 환난 때의 산성이시로다", "The LORD will also be a high tower for the oppressed; a high tower in times of trouble."],
  [2, "시 118:17", "내가 죽지 않고 살아서 여호와의 행사를 선포하리로다", "I will not die, but live, and declare Yah’s works."],
  [3, "시 119:28", "나의 영혼이 눌림을 인하여 녹사오니 주의 말씀대로 나를 세우소서", "My soul is weary with sorrow: strengthen me according to your word."],
  [0, "시 103:2", "내 영혼아 여호와를 송축하며 그 모든 은택을 잊지 말지어다", "Praise the LORD, my soul, and don’t forget all his benefits"],
  [1, "시 116:7", "내 영혼아 네 평안함에 돌아갈지어다 여호와께서 너를 후대하심이로다", "Return to your rest, my soul, for the LORD has dealt bountifully with you."],
  [2, "잠 18:10", "여호와의 이름은 견고한 망대라 의인은 그리로 달려가서 안전함을 얻느니라", "The LORD’s name is a strong tower: the righteous run to him, and are safe."],
  [3, "시 22:19", "여호와여 멀리하지 마옵소서 나의 힘이시여 속히 나를 도우소서", "But don’t be far off, the LORD. You are my help: hurry to help me."],
  [0, "눅 1:37", "대저 하나님의 모든 말씀은 능치 못하심이 없느니라", "For nothing spoken by God is impossible."],
  [1, "시 121:1", "내가 산을 향하여 눈을 들리라 나의 도움이 어디서 올꼬", "I will lift up my eyes to the hills. Where does my help come from?"],
  [2, "사 26:4", "너희는 여호와를 영원히 의뢰하라 주 여호와는 영원한 반석이심이로다", "Trust in the LORD forever; for in Yah, the LORD, is an everlasting Rock."],
  [3, "시 105:4", "여호와와 그 능력을 구할지어다 그 얼굴을 항상 구할지어다", "Seek the LORD and his strength. Seek his face forever more."],
  [0, "고전 16:14", "너희 모든 일을 사랑으로 행하라", "Let all that you do be done in love."],
  [1, "시 121:2", "나의 도움이 천지를 지으신 여호와에게서로다", "My help comes from the LORD, who made heaven and earth."],
  [2, "고후 5:7", "이는 우리가 믿음으로 행하고 보는 것으로 하지 아니함이로라", "for we walk by faith, not by sight."],
  [3, "시 55:16", "나는 하나님께 부르짖으리니 여호와께서 나를 구원하시리로다", "As for me, I will call on God. The LORD will save me."],
  [0, "살전 5:17", "쉬지 말고 기도하라", "Pray without ceasing."],
  [1, "시 139:10", "곧 거기서도 주의 손이 나를 인도하시며 주의 오른손이 나를 붙드시리이다", "Even there your hand will lead me, and your right hand will hold me."],
  [2, "시 3:3", "여호와여 주는 나의 방패시요 나의 영광이시요 나의 머리를 드시는 자니이다", "But you, the LORD, are a shield around me, my glory, and the one who lifts up my head."],
  [3, "시 18:1", "나의 힘이 되신 여호와여 내가 주를 사랑하나이다", "I love you, the LORD, my strength."],
  [0, "약 4:10", "주 앞에서 낮추라 그리하면 주께서 너희를 높이시리라", "Humble yourselves in the sight of the Lord, and he will exalt you."],
  [1, "시 23:3", "내 영혼을 소생시키시고 자기 이름을 위하여 의의 길로 인도하시는도다", "He restores my soul. He guides me in the paths of righteousness for his name’s sake."],
  [2, "시 28:8", "여호와는 저희의 힘이시요 그 기름 부음 받은 자의 구원의 산성이시로다", "The LORD is their strength. He is a stronghold of salvation to his anointed."],
  [3, "시 145:14", "여호와께서는 모든 넘어지는 자를 붙드시며 비굴한 자를 일으키시는도다", "The LORD upholds all who fall, and raises up all those who are bowed down."],
  [0, "전 3:1", "천하에 범사가 기한이 있고 모든 목적이 이룰 때가 있나니", "For everything there is a season, and a time for every purpose under heaven"],
  [1, "시 68:19", "날마다 우리 짐을 지시는 주 곧 우리의 구원이신 하나님을 찬송할지로다", "Blessed be the Lord, who daily bears our burdens, even the God who is our salvation. Selah."],
  [2, "시 56:11", "내가 하나님을 의지하였은즉 두려워 아니하리니 사람이 내게 어찌 하리이까", "I have put my trust in God. I will not be afraid. What can man do to me?"],
  [3, "잠 17:22", "마음의 즐거움은 양약이라도 심령의 근심은 뼈로 마르게 하느니라", "A cheerful heart makes good medicine, but a crushed spirit dries up the bones."],
  [0, "시 34:8", "너희는 여호와의 선하심을 맛보아 알지어다 그에게 피하는 자는 복이 있도다", "Oh taste and see that the LORD is good. Blessed is the man who takes refuge in him."],
  [1, "시 16:1", "하나님이여 나를 보호하소서 내가 주께 피하나이다", "Preserve me, God, for in you do I take refuge."],
  [3, "롬 12:21", "악에게 지지 말고 선으로 악을 이기라", "Don’t be overcome by evil, but overcome evil with good."],
  [0, "시 37:23", "여호와께서 사람의 걸음을 정하시고 그 길을 기뻐하시나니", "A man’s goings are established by the LORD. He delights in his way."],
  [1, "시 119:114", "주는 나의 은신처요 방패시라 내가 주의 말씀을 바라나이다", "You are my hiding place and my shield. I hope in your word."],
  [3, "빌 4:4", "주 안에서 항상 기뻐하라 내가 다시 말하노니 기뻐하라", "Rejoice in the Lord always! Again I will say, “Rejoice!”"],
  [0, "벧전 5:6", "그러므로 하나님의 능하신 손 아래서 겸손하라 때가 되면 너희를 높이시리라", "Humble yourselves therefore under the mighty hand of God, that he may exalt you in due time"],
  [1, "시 71:5", "주 여호와여 주는 나의 소망이시요 나의 어릴 때부터 의지시라", "For you are my hope, Lord the LORD; my confidence from my youth."],
  [3, "살전 5:16", "항상 기뻐하라", "Rejoice always."],
  [1, "히 13:8", "예수 그리스도는 어제나 오늘이나 영원토록 동일하시니라", "Jesus Christ is the same yesterday, today, and forever."],
  [3, "시 118:1", "여호와께 감사하라 저는 선하시며 그 인자하심이 영원함이로다", "Give thanks to the LORD, for he is good, for his loving kindness endures forever."],
  [1, "요일 4:19", "우리가 사랑함은 그가 먼저 우리를 사랑하셨음이라", "We love him, because he first loved us."],
  [3, "시 28:6", "여호와를 찬송함이여 내 간구하는 소리를 들으심이로다", "Blessed be the LORD, because he has heard the voice of my petitions."],
  [1, "출 33:14", "여호와께서 가라사대 내가 친히 가리라 내가 너로 편케 하리라", "He said, “My presence will go with you, and I will give you rest.”"],
  [1, "민 6:24", "여호와는 네게 복을 주시고 너를 지키시기를 원하며", "the LORD bless you, and keep you."],
  [1, "사 40:8", "풀은 마르고 꽃은 시드나 우리 하나님의 말씀은 영영히 서리라 하라", "The grass withers, the flower fades; but the word of our God stands forever."],
  [1, "시 86:7", "나의 환난 날에 내가 주께 부르짖으리니 주께서 내게 응답하시리이다", "In the day of my trouble I will call on you, for you will answer me."],
  [1, "시 63:7", "주는 나의 도움이 되셨음이라 내가 주의 날개 그늘에서 즐거이 부르리이다", "For you have been my help. I will rejoice in the shadow of your wings."],
  [1, "시 3:5", "내가 누워 자고 깨었으니 여호와께서 나를 붙드심이로다", "I laid myself down and slept. I awakened; for the LORD sustains me."]
];
const poolOf = ctx => { const k = THEMES.findIndex(x => x[0] === settingsOf(ctx).category); return k < 0 ? V : V.filter(v => v[0] === k); };
const todayOf = ctx => dayOf(ctx.now, ctx.timeZone);
const skipOf = ctx => (ctx.state.on === todayOf(ctx) ? ctx.state.skip : 0);
const verseAt = (ctx, back = 0) => { const pool = poolOf(ctx), n = pool.length, i = (((todayOf(ctx) - back + (back ? 0 : skipOf(ctx))) % n) + n) % n; return pool[i]; };
// 색 탭: 주제 이름을 담는 작은 인덱스 탭
const tab = (v, font = 13, withEn = false) => HStack({ spacing: 6, padding: { horizontal: 10 }, height: 30, background: THEMES[v[0]][2], cornerRadius: 8, accentable: true },
  Icon(THEMES[v[0]][3], { font: 17, style: "fill", color: "#FFFFFF" }), Text(THEMES[v[0]][0] + (withEn ? " · " + THEMES[v[0]][1] : ""), { font, weight: "semibold", color: "#FFFFFF", lineLimit: 1 }));
const head = (v, font, withEn) => HStack({ spacing: 8, ...LEFT }, tab(v, font, withEn), Spacer({ minLength: 4 }), second(v[1], font, { fixedSize: true }));
const ko = (v, font, lines, o = {}) => t(v[2], font, font >= 20 ? "bold" : "semibold", { lineLimit: lines, ...LEFT, ...o });
const en = (v, font, lines) => second(v[3], font, { lineLimit: lines, ...LEFT });

widget = {
  layout: 2,
  initialState: { skip: 0, on: 0 },
  refreshMinutes: 720,
  settings: { category: { title: "카테고리", type: "list", choices: CHOICES, default: "전체" } },
  actions: {
    next(ctx) { const d = todayOf(ctx); if (ctx.state.on !== d) { ctx.state.on = d; ctx.state.skip = 0; } ctx.state.skip += 1; },
    today(ctx) { ctx.state.skip = 0; ctx.state.on = todayOf(ctx); },
  },
  leftOut: { small: ["next", "today"], medium: ["next", "today"] },
  timeline(ctx) { return midnights(ctx.now); },
  render(ctx) {
    const f = ctx.family, v = verseAt(ctx), moved = skipOf(ctx) > 0;
    const col = { ...root, align: "leading", spacing: 0 };
    const buttons = HStack({ spacing: 8, margin: { horizontal: -4, bottom: -4 } }, quiet("다른 말씀", "next", undefined, { icon: "shuffle" }), quiet("오늘 말씀", "today", undefined, { hidden: !moved }), Spacer({ minLength: 0 }));
    if (f === "small") return VStack({ ...col, spacing: 6 }, ko(v, 13, 7), Spacer({ minLength: 0 }), second(v[1], 13));
    if (f === "medium") return HStack({ ...root, spacing: 12, align: "top" },
      VStack({ align: "leading", spacing: 8, width: 72, maxHeight: "infinity" }, Icon(THEMES[v[0]][3], { font: 20, style: "fill", color: "#FFFFFF", width: 36, height: 36, background: THEMES[v[0]][2], cornerRadius: 12, label: THEMES[v[0]][0], accentable: true }),
        t(THEMES[v[0]][0], 13, "semibold"), Spacer({ minLength: 0 }), second(v[1], 13, { lineLimit: 2 })),
      VStack({ align: "leading", spacing: 0, ...FULL }, ko(v, 20, 4), Spacer({ minLength: 0 })));
    if (f === "extraWide") {
      const past = [1, 2, 3].map(k => verseAt(ctx, k));
      return HStack({ ...root, spacing: 32, align: "top" },
        VStack({ align: "leading", spacing: 12, ...FULL }, head(v, 15, true), ko(v, 28, 4), en(v, 17, 4), Spacer({ minLength: 0 }), buttons),
        VStack({ align: "leading", spacing: 16, ...FULL }, t("지난 말씀", 17, "semibold"), past.map(p => VStack({ align: "leading", spacing: 6, ...LEFT }, t(p[1] + " · " + THEMES[p[0]][0], 15, "semibold"), second(p[2], 15, { lineLimit: 3, ...LEFT }))), Spacer({ minLength: 0 })));
    }
    const xl = f === "extraLarge";
    const week = xl ? VStack({ align: "leading", spacing: 8, ...LEFT, padding: { top: 8 } }, t("이번 주 말씀", 17, "semibold"),
      HStack({ spacing: 0, ...LEFT }, [-3, -2, -1, 0, 1, 2, 3].map(k => { const p = verseAt(ctx, -k), day = todayOf(ctx) + k; return VStack({ spacing: 4, maxWidth: "infinity" },
        Text(sayDay(day, "ko-KR", { weekday: "narrow" }), { font: 15, weight: k === 0 ? "bold" : "regular", color: k === 0 ? NAVY : { light: "#1F2937B3", dark: "#F1F2F4B3" } }),
        Icon(THEMES[p[0]][3], { font: 17, style: "fill", color: "#FFFFFF", width: 36, height: 36, background: THEMES[p[0]][2], cornerRadius: 18, opacity: k === 0 ? 1 : 0.55, label: THEMES[p[0]][0] })); }))) : null;
    return VStack({ ...col, spacing: 12 }, head(v, 15, true), ko(v, 28, 4), en(v, 17, 4), week, Spacer({ minLength: 0 }), buttons);
  },
  extraWide: ctx => widget.render(ctx),
  lockScreen: {
    circular: ctx => VStack({ spacing: 0 }, Icon(THEMES[verseAt(ctx)[0]][3], { font: 17, label: THEMES[verseAt(ctx)[0]][0] }), Text(THEMES[verseAt(ctx)[0]][0], { font: 12, weight: "semibold", lineLimit: 1, minScale: 0.6 })),
    rectangular: ctx => { const v = verseAt(ctx); return VStack({ align: "leading", spacing: 0, maxWidth: "infinity", frameAlign: "leading" },
      v[2].length <= 18 ? Text(v[2], { font: 15, weight: "semibold", lineLimit: 2 }) : v[2].length <= 28 ? Text(v[2], { font: 13, weight: "semibold", lineLimit: 3 }) : Text(v[2], { font: 12, weight: "semibold", lineLimit: 4 }),
      v[2].length <= 18 ? Text(v[1], { font: 13, color: "secondary", lineLimit: 1, minScale: 0.6 }) : null); },
    inline: ctx => Text("오늘의 말씀 " + verseAt(ctx)[1]),
  },
};
