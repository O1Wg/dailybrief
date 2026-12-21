// The rule book: plain data, no logic. To change what counts as a bot, edit this file.
//
// Every regular expression here runs on text an attacker controls, so each one is written to
// run in linear time (no nested quantifiers, every "any characters" gap has an upper bound).
// classify.js also cuts the input to a fixed length first. Both steps defend against ReDoS:
// a request crafted to make a regex run for seconds and burn the CPU.

// ---------------------------------------------------------------------------------------
// 1. Paths nobody visits on a static blog. Each rule has a "weight" (strikes) and a decoy.
//    A request to one of these is not a typo: there is no PHP, no WordPress, no .env here.
//    Rules run on the lowercased, decoded path. The first matching rule wins.
//    weight 3 = certain bot (trapped at once), 2 = very likely, 1 = probably (a human could
//    mistype /admin, so that one alone never bans anybody).
// ---------------------------------------------------------------------------------------
export const SCANNER_RULES = [
  { id: "git",       weight: 3, decoy: "git",      re: /(?:^|\/)\.git(?:\/|$)/ },
  { id: "env",       weight: 3, decoy: "env",      re: /(?:^|\/)\.env(?:[\/.\-_]|$)/ },
  { id: "dotfiles",  weight: 3, decoy: "notfound", re: /(?:^|\/)\.(?:aws|ssh|npmrc|netrc|pgpass|bash_history|bashrc|zshrc|htaccess|htpasswd|ds_store|dockerenv|docker|vscode|idea|svn|hg|bzr|gitignore|gitconfig|git-credentials)(?:[\/.\-_]|$)/ },
  // wp-admin, wp-login ... at ANY depth: scanners also try /blog/wp-login.php, /old/wp-admin/ and so on.
  { id: "wordpress", weight: 3, decoy: "login",    re: /(?:^|\/)wp-(?:admin|login|content|includes|json|config|cron|signup|trackback|mail|links-opml)(?:[\/.\-_]|$)|^\/(?:wordpress|wp)(?:[\/.\-_]|$)/ },
  { id: "php",       weight: 3, decoy: "login",    re: /\.(?:php\d?|phtml|phar|inc)(?:\/|$)/ },
  { id: "server-pages", weight: 3, decoy: "notfound", re: /\.(?:aspx?|ashx|asmx|axd|jspx?|jsf|do|action|cfm|cgi|pl)(?:\/|$)/ },
  // ("mysql" alone is NOT here: it is a plausible name for a blog post.)
  { id: "db-admin",  weight: 3, decoy: "login",    re: /(?:^|\/)(?:phpmyadmin\d*|pma|myadmin|mysqladmin|adminer|dbadmin|sqladmin|phpmanager|websql)(?:[\/.\-_]|$)/ },
  { id: "control-panels", weight: 3, decoy: "login", re: /^\/(?:cpanel|whm|plesk|webmail|roundcube|squirrelmail|horde|webadmin|manager\/html|tomcat|jmx-console|web-console|solr|jenkins|grafana|kibana|zabbix|nagios|owa|ecp|autodiscover|remote\/login|global-protect|dana-na|mgmt\/tm|nacos|druid|geoserver)(?:[\/.\-_]|$)/ },
  { id: "debug-endpoints", weight: 3, decoy: "notfound", re: /^\/(?:actuator|server-status|server-info|console|telescope|_profiler|_debugbar|_ignition|phpinfo|jolokia)(?:[\/.\-_]|$)/ },
  { id: "appliances", weight: 3, decoy: "notfound", re: /^\/(?:cgi-bin|boaform|hnap1|goform|setup\.cgi|sap|axis2?|struts|servlet|invoker|jmx|vpn|sslvpn|\+cscoe\+)(?:[\/.\-_]|$)/ },
  { id: "app-secrets", weight: 3, decoy: "notfound", re: /^\/(?:vendor|node_modules|bower_components|composer\.(?:json|lock|phar)|package(?:-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|gruntfile\.js|gulpfile\.js|webpack\.config\.js|dockerfile|docker-compose\.ya?ml|makefile|jenkinsfile|web\.config|appsettings(?:\.\w+)?\.json|config\.(?:json|ya?ml|php|inc|js|bak|old|ini|toml)|settings\.py|local_settings\.py|database\.ya?ml|credentials(?:\.\w+)?|secrets?(?:\.\w+)?|id_rsa(?:\.pub)?|id_dsa|id_ecdsa|id_ed25519|authorized_keys|known_hosts|passwd|shadow)(?:[\/.\-_]|$)/ },
  { id: "backups",   weight: 3, decoy: "notfound", re: /\.(?:bak|backup|old|orig|save|swp|swo|tmp|sql|sqlite3?|db|mdb|dump|tar|tgz|gz|bz2|7z|rar|zip|log|conf|cfg|ini|key|pem|p12|pfx|jks)$/ },
  { id: "webshells", weight: 3, decoy: "notfound", re: /(?:^|\/)(?:c99|r57|b374k|wso|alfa|indoxploit|webshell|eval-stdin|filemanager|elfinder|kcfinder|ckfinder|fckeditor)(?:\.\w+)?(?:\/|$)/ },
  // Weaker signals: a curious human could type these, so they cost fewer strikes.
  { id: "api-probe",   weight: 2, decoy: "notfound", re: /^\/(?:api|rest|v[1-3]|graphql|graphiql|swagger|api-docs|openapi|rpc|jsonrpc|trpc)(?:[\/.\-_]|$)/ },
  { id: "login-pages", weight: 1, decoy: "login",    re: /^\/(?:admin|administrator|login|log-in|logon|signin|sign-in|signup|register|user|users|account|accounts|dashboard|panel|backend|staff|portal|auth|cp|controlpanel|moderator|manager|webmaster|siteadmin|sysadmin|root)(?:[\/.\-_]|$)/ },
];

// ---------------------------------------------------------------------------------------
// 2. Attack payloads. Checked in the decoded URL (path + query string).
//    This site has no server-side code or database, so these can never succeed; they only
//    tell us the sender is a scanner. Each costs 3 strikes.
// ---------------------------------------------------------------------------------------
export const ATTACK_URL_SIGNATURES = [
  { id: "path-traversal", re: /(?:\.\.[\/\\]|[\/\\]\.\.(?:[\/\\]|$)|%2e%2e|%252e)/i },
  { id: "sensitive-file", re: /\/etc\/(?:passwd|shadow|hosts)|win\.ini|boot\.ini/i },
  { id: "log4shell",      re: /\$\{\s{0,3}(?:jndi|\$\{|lower:|upper:|env:|sys:)/i },
  { id: "shellshock",     re: /\(\)\s{0,5}\{/ },
  { id: "sql-injection",  re: /\bunion\b[\s\S]{0,40}\bselect\b|\binformation_schema\b|\bsleep\s{0,3}\(\s{0,3}\d|\bbenchmark\s{0,3}\(|\bwaitfor\b\s{1,5}\bdelay\b|['"]\s{0,3}\bor\b\s{0,3}['"]?\d+['"]?\s{0,3}=|;\s{0,3}\bdrop\b\s{1,5}\btable\b|\bextractvalue\s{0,3}\(|\bupdatexml\s{0,3}\(/i },
  { id: "xss",            re: /<\s{0,3}(?:script|iframe|svg|img|object|embed|body)\b|javascript\s{0,3}:|\bon(?:error|load|mouseover|focus|click|toggle)\s{0,3}=/i },
  // The (?!=) is for people: some newsletters turn "&id=3" into "&amp;id=3", which is not the command "id".
  { id: "command-injection", re: /[;|`]\s{0,3}(?:cat|ls|id|whoami|uname|wget|curl|nc|bash|sh|powershell|cmd|ping|nslookup|rm|chmod|python3?|perl|php)\b(?!=)|\$\(|\b(?:eval|exec|system|passthru|shell_exec|popen|proc_open|base64_decode)\s{0,3}\(|php:\/\/(?:input|filter)|(?:expect|data|file|gopher|dict|phar):\/\//i },
  { id: "null-byte",      re: /%00|\u0000/ },
];

// Headers are checked with only the two patterns that cannot match a normal browser UA.
// (A broader rule would flag real phones: the Android locale "id-ID" looks like "; id".)
export const ATTACK_HEADER_SIGNATURES = [
  { id: "log4shell",  re: /\$\{\s{0,3}(?:jndi|\$\{|lower:|upper:|env:|sys:)/i },
  { id: "shellshock", re: /\(\)\s{0,5}\{/ },
];

// ---------------------------------------------------------------------------------------
// 3. Robots that announce themselves in the User-Agent header.
//    Each entry: [display name, regex]. Order of checking: bad, AI-training, good.
// ---------------------------------------------------------------------------------------

// Not wanted: SEO/backlink crawlers, vulnerability scanners, site rippers.
export const BAD_BOTS = [
  ["AhrefsBot", /ahrefsbot|ahrefssiteaudit/i],
  ["SemrushBot", /semrushbot/i],
  ["MJ12bot", /mj12bot/i],
  ["DotBot", /\bdotbot\b/i],
  ["BLEXBot", /blexbot/i],
  ["DataForSeoBot", /dataforseobot/i],
  ["Barkrowler", /barkrowler/i],
  ["serpstatbot", /serpstatbot/i],
  ["MegaIndex", /megaindex/i],
  ["ZoominfoBot", /zoominfobot/i],
  ["SEOkicks", /seokicks/i],
  ["Sistrix", /sistrix/i],
  ["LinkpadBot", /linkpadbot/i],
  ["Screaming Frog", /screaming frog/i],
  ["Nikto", /\bnikto\b/i],
  ["sqlmap", /\bsqlmap\b/i],
  ["Nmap", /\bnmap\b/i],
  ["masscan", /\bmasscan\b/i],
  ["zgrab", /\bzgrab\b/i],
  ["WPScan", /\bwpscan\b/i],
  ["Acunetix", /acunetix/i],
  ["Nessus", /\bnessus\b/i],
  ["OpenVAS", /\bopenvas\b/i],
  ["Nuclei", /\bnuclei\b/i],
  ["Dir fuzzers", /dirbuster|gobuster|feroxbuster|\bffuf\b|\bwfuzz\b|dirsearch/i],
  ["Hydra", /\bhydra\b/i],
  ["Burp Suite", /burpsuite/i],
  ["Censys", /censysinspect/i],
  ["Expanse", /expanse, a palo alto/i],
  ["HTTrack", /httrack/i],
  ["Site rippers", /webcopier|webzip|sitesucker|offline explorer/i],
  ["Scrapy", /\bscrapy\b/i],
  ["Heritrix", /heritrix/i],
  ["MauiBot", /mauibot/i],
];

// AI-training crawlers. Blocked by default (POLICY_AI_CRAWLERS), and disallowed in robots.txt.
export const AI_CRAWLERS = [
  ["GPTBot", /gptbot/i],
  ["ClaudeBot", /claudebot|claude-web|anthropic-ai/i],
  ["CCBot", /ccbot/i],
  ["Bytespider", /bytespider/i],
  ["Amazonbot", /amazonbot/i],
  ["Meta-ExternalAgent", /meta-externalagent|meta-webindexer/i],
  ["FacebookBot", /facebookbot/i],
  ["Applebot-Extended", /applebot-extended/i],
  ["Google-Extended", /google-extended/i],
  ["Cohere", /cohere-ai|cohere-training-data-crawler/i],
  ["Diffbot", /diffbot/i],
  ["ImagesiftBot", /imagesiftbot/i],
  ["Omgili", /omgili/i],
  ["Timpibot", /timpibot/i],
  ["AI2Bot", /ai2bot/i],
  ["YouBot", /youbot/i],
  ["PetalBot", /petalbot/i],
  ["Webzio", /webzio/i],
  ["img2dataset", /img2dataset/i],
];

// Welcome: search engines, link previews (what Discord/WhatsApp/X fetch when you paste a link),
// feed readers, uptime monitors, and AI assistants that fetch one page because a person asked.
// A User-Agent can be faked, so this only decides "not blocked by name". These bots still
// obey the rate limit and the traps.
export const GOOD_BOTS = [
  ["Googlebot", /googlebot|google-inspectiontool|googleother|apis-google|mediapartners-google|adsbot-google|feedfetcher-google|storebot-google/i],
  ["Bingbot", /bingbot|bingpreview|msnbot/i],
  ["DuckDuckBot", /duckduckbot|duckassistbot/i],
  ["Applebot", /applebot(?!-extended)/i],
  ["Yahoo Slurp", /yahoo! slurp/i],
  ["Qwant", /qwantify/i],
  ["Facebook preview", /facebookexternalhit|facebot/i],
  ["X preview", /twitterbot/i],
  ["LinkedIn preview", /linkedinbot/i],
  ["Slack preview", /slackbot|slack-imgproxy/i],
  ["Discord preview", /discordbot/i],
  ["Telegram preview", /telegrambot/i],
  ["WhatsApp preview", /^whatsapp\//i],
  ["Pinterest", /pinterest(?:bot)?\//i],
  ["Reddit", /redditbot/i],
  ["Mastodon", /mastodon\//i],
  ["Bluesky", /cardyb/i],
  ["Embedly", /embedly/i],
  ["Skype preview", /skypeuripreview/i],
  ["UptimeRobot", /uptimerobot/i],
  ["Pingdom", /pingdom/i],
  ["Better Stack", /better ?(?:stack|uptime)/i],
  ["Feed reader", /feedly|feedbin|newsblur|inoreader|miniflux|freshrss|netnewswire|tiny tiny rss|flipboard/i],
  // AI search and "fetch this page for me" agents (moved here on purpose: they send readers).
  ["ChatGPT-User", /chatgpt-user/i],
  ["OAI-SearchBot", /oai-searchbot/i],
  ["Claude-User", /claude-user/i],
  ["Claude-SearchBot", /claude-searchbot/i],
  ["Perplexity", /perplexity-user|perplexitybot/i],
];

// ---------------------------------------------------------------------------------------
// 4. Weak signals for "this looks automated" (counted, never blocked by default).
// ---------------------------------------------------------------------------------------
export const AUTOMATION_UA = /\b(?:curl|wget|python-requests|python-urllib3?|python-httpx|aiohttp|go-http-client|apache-httpclient|okhttp|libwww-perl|node-fetch|axios|undici|postmanruntime|insomnia|httpie|mechanize|restsharp|guzzlehttp|java\/\d+|ruby|powershell)\b/i;
export const HEADLESS_UA = /headlesschrome|phantomjs|puppeteer|playwright|selenium|webdriver/i;

// Autonomous systems that are data centers, not homes. A person rarely browses from these.
// (An incomplete list, used only as one small hint among several.)
export const DATACENTER_ASNS = new Set([
  16509, 14618,       // Amazon (AWS)
  15169, 396982,      // Google (Cloud)
  8075,               // Microsoft (Azure)
  14061,              // DigitalOcean
  16276,              // OVH
  24940,              // Hetzner
  63949,              // Linode / Akamai Connected Cloud
  20473,              // Vultr
  51167,              // Contabo
  45102,              // Alibaba Cloud
  45090, 132203,      // Tencent Cloud
  31898,              // Oracle Cloud
  12876,              // Scaleway
  9009,               // M247
  36351,              // IBM / SoftLayer
]);
