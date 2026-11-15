// App/site catalog: curated constant data (APP_CATALOG, SITE_CATALOG), the
// foreground-app identity lookups, and app->preset resolution. Pure data +
// functions with no renderer/main-only deps, so both the settings UI (via
// catalog.ts re-exports) and the main-process pipeline can import it.

// IDs stored on skills. Open-ended string — the catalogs below are
// just the curated picker lists, but users can have any id stored
// (manually-added bundle/AUMID/exe values for apps, or any hostname
// for sites).
export type AppId = string;

// `bundleIds` holds the real reverse-DNS Apple bundle identifiers a skill
// matches against the foreground app's `appBundleId` on macOS/iOS.
// `processName` holds Windows Process.ProcessName values (basename, no
// .exe) for the same app. Apps can have several variants, so both are lists.
// Sites match by hostname instead, so SITE_CATALOG entries leave these unset.
// Sourced from production telemetry and an external app-mappings reference.
export type TargetMeta = {
  id: string;
  name: string;
  emoji?: string;
  bundleIds?: string[];
  processName?: string[];
};

// Curated list of native apps for the picker. `id` is the stable slug we
// store on the skill (and reference from PRESET_APP_DEFAULTS); `bundleIds`
// and `processName` are the platform identifiers we match the foreground
// app against.
export const APP_CATALOG: TargetMeta[] = [
  {
    id: "slack",
    name: "Slack",
    emoji: "💬",
    bundleIds: ["com.tinyspeck.slackmacgap", "com.slack.Slack"],
    processName: ["slack"],
  },
  {
    id: "linear",
    name: "Linear",
    emoji: "📋",
    bundleIds: ["com.linear"],
    processName: ["linear"],
  },
  {
    id: "cursor",
    name: "Cursor",
    emoji: "🧠",
    bundleIds: ["com.todesktop.230313mzl4w4u92"],
    processName: ["cursor"],
  },
  {
    id: "notion",
    name: "Notion",
    emoji: "📝",
    bundleIds: ["notion.id"],
    processName: ["notion"],
  },
  {
    id: "imessage",
    name: "iMessage",
    emoji: "💭",
    bundleIds: ["com.apple.MobileSMS"],
    processName: ["messages"],
  },
  {
    id: "apple-mail",
    name: "Apple Mail",
    emoji: "📮",
    bundleIds: ["com.apple.mail"],
    processName: ["mail"],
  },
  {
    id: "outlook",
    name: "Outlook",
    emoji: "📧",
    bundleIds: ["com.microsoft.Outlook"],
    processName: ["outlook", "olk", "microsoft outlook"],
  },
  {
    id: "spark",
    name: "Spark",
    emoji: "⚡",
    bundleIds: [
      "com.readdle.smartemail-Mac",
      "com.readdle.SparkDesktop",
      "com.readdle.SparkDesktop.appstore",
    ],
    processName: ["spark", "spark mail", "spark desktop"],
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    emoji: "🟢",
    bundleIds: ["net.whatsapp.WhatsApp"],
    processName: ["whatsapp"],
  },
  {
    id: "discord",
    name: "Discord",
    emoji: "🎮",
    bundleIds: ["com.hnc.Discord", "com.discordapp.Discord"],
    processName: ["discord"],
  },
  {
    id: "superhuman",
    name: "Superhuman",
    emoji: "🦸",
    bundleIds: ["com.superhuman.electron"],
    processName: ["superhuman"],
  },
  // --- Imported from an external app-mappings reference, bundle IDs
  // verbatim; slugs derived from the app name; emoji omitted (the picker
  // falls back via targetById). ---
  {
    id: "google-chrome",
    name: "Google Chrome",
    bundleIds: ["com.google.Chrome"],
    processName: ["chrome", "google chrome"],
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    bundleIds: [
      "com.openai.chat",
      "com.google.Chrome.app.cadlkienfkclaiaibeoongdcgmdikeeg",
      "com.microsoft.edgemac.app.cadlkienfkclaiaibeoongdcgmdikeeg",
      "com.google.Chrome.app.ganbajppaokgbfcobnjemmjhmmlfccig",
    ],
    processName: ["chatgpt"],
  },
  {
    id: "arc",
    name: "Arc",
    bundleIds: ["company.thebrowser.Browser"],
    processName: ["arc"],
  },
  {
    id: "claude",
    name: "Claude",
    bundleIds: [
      "com.anthropic.claudefordesktop",
      "com.google.Chrome.app.fmpnliohjhemenmnlpbfagaolkdacoja",
    ],
    processName: ["claude"],
  },
  {
    id: "safari",
    name: "Safari",
    bundleIds: ["com.apple.Safari"],
    processName: ["safari"],
  },
  {
    id: "windsurf",
    name: "Windsurf",
    bundleIds: ["com.exafunction.windsurf"],
    processName: ["windsurf"],
  },
  {
    id: "brave-browser",
    name: "Brave Browser",
    bundleIds: ["com.brave.Browser"],
    processName: ["brave", "brave browser"],
  },
  {
    id: "apple-notes",
    name: "Apple Notes",
    bundleIds: ["com.apple.Notes"],
    processName: ["notes"],
  },
  {
    id: "telegram",
    name: "Telegram",
    bundleIds: ["ru.keepcoder.Telegram", "com.tdesktop.Telegram"],
    processName: ["telegram"],
  },
  {
    id: "microsoft-word",
    name: "Microsoft Word",
    bundleIds: ["com.microsoft.Word"],
    processName: ["winword", "microsoft word"],
  },
  {
    id: "perplexity",
    name: "Perplexity",
    bundleIds: [
      "ai.perplexity.mac",
      "ai.perplexity.macv3",
      "ai.perplexity.perplexity-mac",
    ],
    processName: ["perplexity"],
  },
  {
    id: "vs-code",
    name: "VS Code",
    bundleIds: ["com.microsoft.VSCode"],
    processName: ["code"],
  },
  {
    id: "firefox",
    name: "Firefox",
    bundleIds: ["org.mozilla.firefox"],
    processName: ["firefox"],
  },
  {
    id: "microsoft-teams",
    name: "Microsoft Teams",
    bundleIds: ["com.microsoft.teams", "com.microsoft.teams2"],
    processName: ["ms-teams", "msteams", "microsoft teams"],
  },
  {
    id: "zoom",
    name: "Zoom",
    bundleIds: ["us.zoom.xos"],
    processName: ["zoom"],
  },
  {
    id: "terminal",
    name: "Terminal",
    bundleIds: ["com.apple.Terminal"],
    processName: ["windowsterminal", "cmd", "powershell", "pwsh"],
  },
  {
    id: "microsoft-excel",
    name: "Microsoft Excel",
    bundleIds: ["com.microsoft.Excel"],
    processName: ["excel", "microsoft excel"],
  },
  {
    id: "microsoft-powerpoint",
    name: "Microsoft PowerPoint",
    bundleIds: ["com.microsoft.Powerpoint"],
    processName: ["powerpnt", "microsoft powerpoint"],
  },
  {
    id: "obsidian",
    name: "Obsidian",
    bundleIds: ["md.obsidian"],
    processName: ["obsidian"],
  },
  {
    id: "figma",
    name: "Figma",
    bundleIds: ["com.figma.Desktop"],
    processName: ["figma"],
  },
  {
    id: "microsoft-onenote",
    name: "Microsoft OneNote",
    bundleIds: ["com.microsoft.onenote.mac"],
    processName: ["onenote", "microsoft onenote"],
  },
  {
    id: "evernote",
    name: "Evernote",
    bundleIds: ["com.evernote.Evernote"],
    processName: ["evernote"],
  },
  {
    id: "asana",
    name: "Asana",
    bundleIds: ["com.electron.asana"],
    processName: ["asana"],
  },
  {
    id: "clickup",
    name: "ClickUp",
    bundleIds: ["com.clickup.desktop-app"],
    processName: ["clickup"],
  },
  {
    id: "miro",
    name: "Miro",
    bundleIds: ["com.electron.realtimeboard"],
    processName: ["miro"],
  },
  {
    id: "airtable",
    name: "Airtable",
    bundleIds: ["com.FormaGrid.Airtable"],
    processName: ["airtable"],
  },
  {
    id: "intellij-idea",
    name: "IntelliJ IDEA",
    bundleIds: ["com.jetbrains.intellij"],
    processName: ["intellij idea", "idea64"],
  },
  {
    id: "deepl",
    name: "DeepL",
    bundleIds: ["com.linguee.DeepLCopyTranslator"],
    processName: ["deepl"],
  },
  { id: "kindle", name: "Kindle", bundleIds: ["com.amazon.Kindle"] },
  { id: "spotify", name: "Spotify", bundleIds: ["com.spotify.client"] },
  {
    id: "grammarly",
    name: "Grammarly",
    bundleIds: ["com.grammarly.ProjectLlama"],
  },
  {
    id: "shortwave",
    name: "Shortwave",
    bundleIds: [
      "com.electron.shortwave",
      "com.google.Chrome.app.lnachpgegbbmnnlgpokibfjlmppeciah",
    ],
    processName: ["shortwave"],
  },
  { id: "poe", name: "Poe", bundleIds: ["com.quora.poe.electron"] },
  { id: "raycast", name: "Raycast", bundleIds: ["com.raycast.macos"] },
  {
    id: "trae",
    name: "Trae",
    bundleIds: ["com.trae.app"],
    processName: ["trae"],
  },
  {
    id: "warp",
    name: "Warp",
    bundleIds: ["dev.warp.Warp-Stable"],
    processName: ["warp"],
  },
  {
    id: "beeper",
    name: "Beeper",
    bundleIds: ["com.automattic.beeper.desktop", "im.beeper"],
    processName: ["beeper"],
  },
  {
    id: "code-insiders",
    name: "Code - Insiders",
    bundleIds: ["com.microsoft.VSCodeInsiders"],
    processName: ["code - insiders"],
  },
  {
    id: "pages",
    name: "Pages",
    bundleIds: ["com.apple.iWork.Pages"],
    processName: ["pages"],
  },
  {
    id: "vivaldi",
    name: "Vivaldi",
    bundleIds: ["com.vivaldi.Vivaldi"],
    processName: ["vivaldi"],
  },
  {
    id: "sublime-text",
    name: "Sublime Text",
    bundleIds: ["com.sublimetext.4", "com.sublimetext.3"],
    processName: ["sublime text"],
  },
  {
    id: "google-chat",
    name: "Google Chat",
    bundleIds: ["com.google.Chrome.app.mdpkiolbdkhdjpekfbkbmhigcaggjagi"],
    processName: ["google chat"],
  },
  {
    id: "sidekick",
    name: "Sidekick",
    bundleIds: ["com.pushplaylabs.sidekick"],
  },
  {
    id: "scrivener",
    name: "Scrivener",
    bundleIds: ["com.literatureandlatte.scrivener3"],
    processName: ["scrivener"],
  },
  {
    id: "bear",
    name: "Bear",
    bundleIds: ["net.shinyfrog.bear"],
    processName: ["bear"],
  },
  {
    id: "opera",
    name: "Opera",
    bundleIds: ["com.operasoftware.Opera"],
    processName: ["opera"],
  },
  {
    id: "citrix-viewer",
    name: "Citrix Viewer",
    bundleIds: ["com.citrix.receiver.icaviewer.mac"],
  },
  { id: "reflect", name: "Reflect", bundleIds: ["app.reflect.ReflectDesktop"] },
  { id: "anki", name: "Anki", bundleIds: ["net.ankiweb.dtop"] },
  {
    id: "heptabase",
    name: "Heptabase",
    bundleIds: ["app.projectmeta.projectmeta"],
    processName: ["heptabase"],
  },
  {
    id: "airmail",
    name: "Airmail",
    bundleIds: ["it.bloop.airmail2"],
    processName: ["airmail"],
  },
  {
    id: "drafts",
    name: "Drafts",
    bundleIds: ["com.agiletortoise.Drafts-OSX"],
    processName: ["drafts"],
  },
  {
    id: "mimestream",
    name: "Mimestream",
    bundleIds: ["com.mimestream.Mimestream"],
    processName: ["mimestream"],
  },
  {
    id: "texts",
    name: "Texts",
    bundleIds: ["com.texts.Texts", "com.kishanbagaria.jack"],
    processName: ["texts"],
  },
  { id: "mailmate", name: "MailMate", bundleIds: ["com.freron.MailMate"] },
  { id: "line", name: "Line", bundleIds: ["jp.naver.line.mac"] },
  {
    id: "missive",
    name: "Missive",
    bundleIds: ["com.missiveapp.osx"],
    processName: ["missive"],
  },
  {
    id: "bbedit",
    name: "BBEdit",
    bundleIds: ["com.barebones.bbedit"],
    processName: ["bbedit"],
  },
  {
    id: "workflowy",
    name: "WorkFlowy",
    bundleIds: ["com.workflowy.desktop"],
    processName: ["workflowy"],
  },
  {
    id: "lark",
    name: "Lark",
    bundleIds: ["com.electron.lark"],
    processName: ["lark"],
  },
  {
    id: "todoist",
    name: "Todoist",
    bundleIds: ["com.todoist.mac.Todoist"],
    processName: ["todoist"],
  },
  { id: "bitwarden", name: "Bitwarden", bundleIds: ["com.bitwarden.desktop"] },
  {
    id: "ia-writer",
    name: "iA Writer",
    bundleIds: ["pro.writer.mac"],
    processName: ["ia writer"],
  },
  {
    id: "dbeaver",
    name: "DBeaver",
    bundleIds: ["org.jkiss.dbeaver.core.product"],
    processName: ["dbeaver"],
  },
  { id: "postico", name: "Postico", bundleIds: ["at.eggerapps.Postico"] },
  { id: "datagrip", name: "DataGrip", bundleIds: ["com.jetbrains.datagrip"] },
  {
    id: "pycharm",
    name: "PyCharm",
    bundleIds: ["com.jetbrains.pycharm"],
    processName: ["pycharm"],
  },
  {
    id: "webstorm",
    name: "WebStorm",
    bundleIds: ["com.jetbrains.WebStorm"],
    processName: ["webstorm"],
  },
  { id: "tableplus", name: "TablePlus", bundleIds: ["com.tinyapp.TablePlus"] },
  {
    id: "rubymine",
    name: "RubyMine",
    bundleIds: ["com.jetbrains.rubymine"],
    processName: ["rubymine"],
  },
  {
    id: "affinity-designer",
    name: "Affinity Designer",
    bundleIds: ["com.seriflabs.affinitydesigner"],
  },
  {
    id: "affinity-photo",
    name: "Affinity Photo",
    bundleIds: ["com.seriflabs.affinityphoto"],
  },
  {
    id: "affinity-publisher",
    name: "Affinity Publisher",
    bundleIds: ["com.seriflabs.affinitypublisher"],
  },
  { id: "sketch", name: "Sketch", bundleIds: ["com.bohemiancoding.sketch3"] },
  { id: "numbers", name: "Numbers", bundleIds: ["com.apple.iWork.Numbers"] },
  { id: "keynote", name: "Keynote", bundleIds: ["com.apple.iWork.Keynote"] },
  { id: "gimp", name: "GIMP", bundleIds: ["org.gimp.gimp-2.10"] },
  {
    id: "logseq",
    name: "LogSeq",
    bundleIds: ["com.electron.logseq"],
    processName: ["logseq"],
  },
  {
    id: "screenflow",
    name: "Screenflow",
    bundleIds: ["net.telestream.screenflow9"],
  },
  {
    id: "tailscale",
    name: "Tailscale",
    bundleIds: ["io.tailscale.ipn.macsys"],
  },
  { id: "insomnia", name: "Insomnia", bundleIds: ["com.insomnia.app"] },
  {
    id: "signal",
    name: "Signal",
    bundleIds: ["org.whispersystems.signal-desktop"],
    processName: ["signal"],
  },
  {
    id: "protonmail",
    name: "ProtonMail",
    bundleIds: ["ch.protonmail.desktop"],
    processName: ["proton", "proton mail"],
  },
  {
    id: "things",
    name: "Things",
    bundleIds: ["com.culturedcode.ThingsMac"],
    processName: ["things"],
  },
  {
    id: "final-cut-pro",
    name: "Final Cut Pro",
    bundleIds: ["com.apple.FinalCut"],
  },
  {
    id: "xcode",
    name: "Xcode",
    bundleIds: ["com.apple.dt.Xcode"],
    processName: ["xcode"],
  },
  {
    id: "cleanshot-x",
    name: "CleanShot X",
    bundleIds: ["pl.maketheweb.cleanshotx"],
    processName: ["cleanshot x"],
  },
  {
    id: "obs-studio",
    name: "OBS Studio",
    bundleIds: ["com.obsproject.obs-studio"],
  },
  {
    id: "wechat",
    name: "WeChat",
    bundleIds: ["com.tencent.xinWeChat"],
    processName: ["wechat"],
  },
  {
    id: "messenger",
    name: "Messenger",
    bundleIds: ["com.facebook.archon"],
    processName: ["messenger"],
  },
  {
    id: "viber",
    name: "Viber",
    bundleIds: ["com.viber.osx"],
    processName: ["viber"],
  },
  { id: "gmail", name: "Gmail", emoji: "✉️", bundleIds: ["com.google.Gmail"] },
  {
    id: "thunderbird",
    name: "Thunderbird",
    bundleIds: ["org.mozilla.thunderbird"],
    processName: ["thunderbird"],
  },
  {
    id: "postbox",
    name: "Postbox",
    bundleIds: ["com.postbox-inc.postbox"],
    processName: ["postbox"],
  },
  {
    id: "em-client",
    name: "eM Client",
    bundleIds: ["com.emclient.mail.client"],
    processName: ["mailclient"],
  },
  {
    id: "mailspring",
    name: "Mailspring",
    bundleIds: ["com.mailspring.mailspring"],
    processName: ["mailspring"],
  },
  {
    id: "edison-mail",
    name: "Edison Mail",
    bundleIds: ["com.edisonmail.edisonmail"],
  },
  {
    id: "front",
    name: "Front",
    bundleIds: ["com.frontapp.Front"],
    processName: ["front"],
  },
  {
    id: "hey",
    name: "HEY",
    bundleIds: ["com.hey.app.desktop"],
    processName: ["hey"],
  },
  { id: "canary-mail", name: "Canary Mail", bundleIds: ["io.canarymail.mac"] },
  { id: "codex", name: "Codex", bundleIds: ["com.openai.codex"] },
  { id: "ghostty", name: "Ghostty", bundleIds: ["com.mitchellh.ghostty"] },
  { id: "zed", name: "Zed", bundleIds: ["dev.zed.Zed"], processName: ["zed"] },
  { id: "kiro", name: "Kiro", processName: ["kiro"] },
  { id: "antigravity", name: "Antigravity", processName: ["antigravity"] },
  { id: "positron", name: "Positron", processName: ["positron"] },
  { id: "lm-studio", name: "LM Studio", processName: ["lm studio"] },
  { id: "ollama", name: "Ollama", processName: ["ollama app"] },
  { id: "zalo", name: "Zalo", processName: ["zalo"] },
];

// Curated list of websites for the picker menu. Its id is a hostname;
// choosing one stores it on a skill's includedSites (grouping only). Preset
// resolution for a browser tab is separate — see PRESET_SITE_DEFAULTS /
// resolvePresetForHostname below.
export const SITE_CATALOG: TargetMeta[] = [
  { id: "mail.google.com", name: "Gmail (web)", emoji: "✉️" },
  { id: "outlook.live.com", name: "Outlook (web)", emoji: "📧" },
  { id: "outlook.office.com", name: "Outlook 365 (web)", emoji: "📧" },
  { id: "app.slack.com", name: "Slack (web)", emoji: "💬" },
  { id: "linear.app", name: "Linear (web)", emoji: "📋" },
  { id: "notion.com", name: "Notion (web)", emoji: "📝" },
  { id: "notion.so", name: "Notion (legacy)", emoji: "📝" },
  { id: "web.whatsapp.com", name: "WhatsApp (web)", emoji: "🟢" },
  { id: "discord.com", name: "Discord (web)", emoji: "🎮" },
  { id: "x.com", name: "X / Twitter", emoji: "🐦" },
  { id: "github.com", name: "GitHub", emoji: "🐙" },
  // --- Web apps from an external app-mappings reference (url-only entries). ---
  { id: "docs.google.com", name: "Google Docs" },
  { id: "gemini.google.com", name: "Google Gemini" },
  { id: "replit.com", name: "Replit" },
  { id: "calendar.google.com", name: "Google Calendar" },
  { id: "meet.google.com", name: "Google Meet" },
  { id: "drive.google.com", name: "Google Drive" },
  { id: "messenger.com", name: "Messenger" },
  { id: "trello.com", name: "Trello" },
  { id: "linkedin.com", name: "LinkedIn" },
  { id: "instagram.com", name: "Instagram" },
  { id: "facebook.com", name: "Facebook" },
  { id: "reddit.com", name: "Reddit" },
  { id: "youtube.com", name: "YouTube" },
  { id: "canva.com", name: "Canva" },
  { id: "colab.research.google.com", name: "Google Colab" },
  { id: "v0.dev", name: "v0.dev" },
  { id: "bolt.new", name: "Bolt" },
  { id: "vercel.com", name: "Vercel" },
  { id: "gitlab.com", name: "GitLab" },
  { id: "app.intercom.com", name: "Intercom" },
  { id: "chat.deepseek.com", name: "DeepSeek" },
  { id: "chat.mistral.ai", name: "Mistral AI" },
  { id: "remotedesktop.google.com", name: "Chrome Remote Desktop" },
  { id: "calendly.com", name: "Calendly" },
  { id: "app.fastmail.com", name: "Fastmail" },
  { id: "coda.io", name: "Coda" },
  { id: "netflix.com", name: "Netflix" },
  // --- Web versions of the apps in the preset groups below. ---
  { id: "teams.microsoft.com", name: "Microsoft Teams (web)" },
  { id: "teams.live.com", name: "Microsoft Teams (web, personal)" },
  { id: "teams.cloud.microsoft", name: "Microsoft Teams (cloud.microsoft)" },
  { id: "zoom.us", name: "Zoom (web)" },
  { id: "chat.google.com", name: "Google Chat (web)" },
  { id: "larksuite.com", name: "Lark (web)" },
  { id: "webex.com", name: "Webex (web)" },
  { id: "app.ringcentral.com", name: "RingCentral (web)" },
  { id: "dialpad.com", name: "Dialpad (web)" },
  { id: "loom.com", name: "Loom" },
  { id: "fb.workplace.com", name: "Workplace from Meta" },
  { id: "app.eu.intercom.com", name: "Intercom (EU)" },
  { id: "app.crisp.chat", name: "Crisp" },
  { id: "secure.helpscout.net", name: "Help Scout" },
  { id: "app.usepylon.com", name: "Pylon" },
  { id: "rocket.chat", name: "Rocket.Chat" },
  { id: "zulipchat.com", name: "Zulip" },
  { id: "app.element.io", name: "Element (web)" },
  { id: "web.telegram.org", name: "Telegram (web)" },
  { id: "web.wechat.com", name: "WeChat (web)" },
  { id: "wx.qq.com", name: "WeChat (web, China)" },
  { id: "chat.beeper.com", name: "Beeper (web)" },
  { id: "messages.google.com", name: "Google Messages (web)" },
  { id: "messages.android.com", name: "Android Messages (legacy)" },
  { id: "voice.google.com", name: "Google Voice" },
  { id: "twitter.com", name: "Twitter (legacy)" },
  { id: "mail.superhuman.com", name: "Superhuman (web)" },
  { id: "app.shortwave.com", name: "Shortwave (web)" },
  { id: "mail.proton.me", name: "Proton Mail (web)" },
  { id: "mail.yahoo.com", name: "Yahoo Mail" },
  { id: "mail.zoho.com", name: "Zoho Mail" },
  { id: "mail.zoho.eu", name: "Zoho Mail (EU)" },
  { id: "app.hey.com", name: "HEY (web)" },
  { id: "app.tuta.com", name: "Tuta Mail" },
  { id: "mail.aol.com", name: "AOL Mail" },
  { id: "app.frontapp.com", name: "Front (web)" },
  { id: "mail.missiveapp.com", name: "Missive (web)" },
  { id: "outlook.cloud.microsoft", name: "Outlook (cloud.microsoft)" },
  { id: "outlook.office365.com", name: "Outlook 365 (legacy web)" },
  { id: "chatgpt.com", name: "ChatGPT (web)" },
  { id: "chat.openai.com", name: "ChatGPT (legacy web)" },
  { id: "claude.ai", name: "Claude (web)" },
  { id: "perplexity.ai", name: "Perplexity (web)" },
  { id: "perplexity.com", name: "Perplexity (alternate)" },
  { id: "pi.ai", name: "Pi" },
  { id: "meta.ai", name: "Meta AI" },
  { id: "aistudio.google.com", name: "Google AI Studio" },
  { id: "v0.app", name: "v0.app" },
  { id: "lovable.dev", name: "Lovable" },
  { id: "cursor.com", name: "Cursor (web)" },
  { id: "console.anthropic.com", name: "Anthropic Console" },
  { id: "platform.claude.com", name: "Claude Platform" },
  { id: "platform.openai.com", name: "OpenAI Platform" },
  { id: "t3.chat", name: "T3 Chat" },
  { id: "app.devin.ai", name: "Devin" },
  { id: "openrouter.ai", name: "OpenRouter" },
  { id: "kimi.com", name: "Kimi" },
  { id: "dust.tt", name: "Dust" },
  { id: "notebooklm.google.com", name: "NotebookLM" },
  { id: "gamma.app", name: "Gamma" },
  { id: "genspark.ai", name: "Genspark" },
  { id: "copilot.microsoft.com", name: "Microsoft Copilot" },
  { id: "app.hex.tech", name: "Hex" },
  { id: "studio.firebase.google.com", name: "Firebase Studio" },
  { id: "chat.qwen.ai", name: "Qwen Chat" },
  { id: "chat.lindy.ai", name: "Lindy" },
  { id: "poe.com", name: "Poe (web)" },
  { id: "grok.com", name: "Grok" },
  { id: "word.cloud.microsoft", name: "Word (web)" },
  { id: "onenote.com", name: "OneNote (web)" },
  { id: "workflowy.com", name: "WorkFlowy (web)" },
  { id: "evernote.com", name: "Evernote (web)" },
  { id: "roamresearch.com", name: "Roam Research" },
];

export const appById = (id: string): TargetMeta | undefined =>
  APP_CATALOG.find((a) => a.id === id);

export const siteById = (id: string): TargetMeta | undefined =>
  SITE_CATALOG.find((s) => s.id === id);

// Look up an id in either catalog; falls back to a synthetic entry so
// unknown / manually-added ids still render with a sane label. The
// fallback heuristic: an id that looks like a hostname (contains a dot,
// no spaces) renders with a globe emoji; everything else gets a box.
export const targetById = (id: string): TargetMeta => {
  const known = appById(id) ?? siteById(id);
  const looksLikeHostname = id.includes(".") && !/\s/.test(id);
  const fallbackEmoji = looksLikeHostname ? "🌐" : "📦";
  if (known) return known.emoji ? known : { ...known, emoji: fallbackEmoji };
  return { id, name: id, emoji: fallbackEmoji };
};

// Default formatting preset for the foreground app, keyed by preset id
// (matching the cloud PresetId). App slugs reference APP_CATALOG, which holds
// the validated bundle ids — single source of truth. Apps absent here
// resolve to "default". Categorisation: messaging/email from an external
// per-app classification; all IDEs/code editors are
// mapped to "ai" per product decision. Doc apps split by markdown support:
// "markdown_notes" for apps that render markdown (Notion, Obsidian, Linear,
// WorkFlowy) vs "notes" for rich-text apps that show markdown syntax
// literally (Word, Pages, OneNote, Apple Notes). Spreadsheets, slide decks,
// design canvases, and non-text tools are intentionally omitted (-> default).
export type PresetId =
  | "default"
  | "email"
  | "personal_messages"
  | "work_messages"
  | "notes"
  | "markdown_notes"
  | "ai";

export const PRESET_APP_DEFAULTS: Partial<Record<PresetId, string[]>> = {
  work_messages: ["slack", "microsoft-teams", "zoom", "google-chat", "lark"],
  personal_messages: [
    "imessage",
    "whatsapp",
    "discord",
    "telegram",
    "beeper",
    "texts",
    "signal",
    "wechat",
    "messenger",
    "viber",
    "line",
    "zalo",
  ],
  email: [
    "apple-mail",
    "outlook",
    "spark",
    "superhuman",
    "shortwave",
    "airmail",
    "mimestream",
    "protonmail",
    "gmail",
    "thunderbird",
    "postbox",
    "em-client",
    "mailspring",
    "edison-mail",
    "front",
    "hey",
    "canary-mail",
    "missive",
    "mailmate",
  ],
  markdown_notes: [
    "notion",
    "obsidian",
    "linear",
    "workflowy",
    "bear",
    "ia-writer",
    "drafts",
    "logseq",
    "reflect",
    "heptabase",
  ],
  notes: [
    "apple-notes",
    "microsoft-word",
    "microsoft-onenote",
    "evernote",
    "pages",
    "scrivener",
  ],
  ai: [
    "cursor",
    "chatgpt",
    "claude",
    "windsurf",
    "perplexity",
    "vs-code",
    "intellij-idea",
    "warp",
    "code-insiders",
    "sublime-text",
    "bbedit",
    "dbeaver",
    "datagrip",
    "pycharm",
    "webstorm",
    "rubymine",
    "xcode",
    "codex",
    "ghostty",
    "poe",
    "trae",
    "zed",
    "kiro",
    "antigravity",
    "positron",
    "lm-studio",
    "ollama",
  ],
};

const normalizeAppIdentifier = (value: string): string =>
  value.trim().toLowerCase();

// Flat foreground app identifier -> preset lookup, derived from the slug groups
// above by expanding each app's APP_CATALOG bundleIds and processName.
// Unknown apps -> "default".
const APP_IDENTIFIER_TO_PRESET: Map<string, PresetId> = (() => {
  const m = new Map<string, PresetId>();
  for (const [preset, slugs] of Object.entries(PRESET_APP_DEFAULTS)) {
    for (const slug of slugs ?? []) {
      const app = appById(slug);
      for (const identifier of [
        ...(app?.bundleIds ?? []),
        ...(app?.processName ?? []),
      ]) {
        m.set(normalizeAppIdentifier(identifier), preset as PresetId);
      }
    }
  }
  return m;
})();

export const resolvePresetForBundleId = (
  appBundleId?: string | null,
): PresetId =>
  (appBundleId
    ? APP_IDENTIFIER_TO_PRESET.get(normalizeAppIdentifier(appBundleId))
    : undefined) ?? "default";

// Default formatting preset for the foreground browser tab, keyed by preset id
// — the web counterpart of PRESET_APP_DEFAULTS. Entries are registrable
// hostnames; a "notion.com" entry also covers "www."/"app."/naked via the
// longest-suffix match below. Kept parallel to the app groups so a website
// resolves to the same preset its native app would (Notion/Linear →
// markdown_notes), rather than being limited to the four skills-table presets.
export const PRESET_SITE_DEFAULTS: Partial<Record<PresetId, string[]>> = {
  work_messages: [
    "app.slack.com",
    "teams.microsoft.com",
    "teams.live.com",
    "teams.cloud.microsoft",
    "zoom.us",
    "chat.google.com",
    "meet.google.com",
    "larksuite.com",
    "webex.com",
    "app.ringcentral.com",
    "dialpad.com",
    "linkedin.com",
    "loom.com",
    "fb.workplace.com",
    "app.intercom.com",
    "app.eu.intercom.com",
    "app.crisp.chat",
    "secure.helpscout.net",
    "app.usepylon.com",
    "rocket.chat",
    "zulipchat.com",
    "app.element.io",
  ],
  personal_messages: [
    "web.whatsapp.com",
    "discord.com",
    "web.telegram.org",
    "web.wechat.com",
    "wx.qq.com",
    "messenger.com",
    "chat.beeper.com",
    "messages.google.com",
    "messages.android.com",
    "voice.google.com",
    "x.com",
    "twitter.com",
    "instagram.com",
    "facebook.com",
    "reddit.com",
  ],
  email: [
    "mail.google.com",
    "outlook.live.com",
    "outlook.office.com",
    "outlook.office365.com",
    "outlook.cloud.microsoft",
    "mail.superhuman.com",
    "app.shortwave.com",
    "mail.proton.me",
    "app.fastmail.com",
    "mail.yahoo.com",
    "mail.zoho.com",
    "mail.zoho.eu",
    "app.hey.com",
    "app.tuta.com",
    "mail.aol.com",
    "app.frontapp.com",
    "mail.missiveapp.com",
  ],
  markdown_notes: [
    "notion.so",
    "notion.com",
    "linear.app",
    "workflowy.com",
    "coda.io",
    "roamresearch.com",
  ],
  notes: [
    "docs.google.com",
    "word.cloud.microsoft",
    "onenote.com",
    "evernote.com",
  ],
  ai: [
    "chatgpt.com",
    "chat.openai.com",
    "claude.ai",
    "gemini.google.com",
    "perplexity.ai",
    "perplexity.com",
    "pi.ai",
    "meta.ai",
    "aistudio.google.com",
    "notebooklm.google.com",
    "copilot.microsoft.com",
    "chat.deepseek.com",
    "chat.mistral.ai",
    "chat.qwen.ai",
    "kimi.com",
    "grok.com",
    "poe.com",
    "t3.chat",
    "openrouter.ai",
    "console.anthropic.com",
    "platform.claude.com",
    "platform.openai.com",
    "cursor.com",
    "app.devin.ai",
    "bolt.new",
    "v0.dev",
    "v0.app",
    "lovable.dev",
    "replit.com",
    "colab.research.google.com",
    "studio.firebase.google.com",
    "app.hex.tech",
    "gamma.app",
    "genspark.ai",
    "dust.tt",
    "chat.lindy.ai",
  ],
};

// Flat hostname -> preset lookup, derived from the groups above.
const HOSTNAME_TO_PRESET: Map<string, PresetId> = (() => {
  const m = new Map<string, PresetId>();
  for (const [preset, hosts] of Object.entries(PRESET_SITE_DEFAULTS)) {
    for (const host of hosts ?? []) {
      m.set(host, preset as PresetId);
    }
  }
  return m;
})();

// Longest-suffix hostname match on label boundaries. Walks the tab hostname's
// own suffixes most→least specific (app.notion.com → notion.com) and returns
// the first seeded site, so one "notion.com" entry covers the www./app./naked
// forms. Whole labels only, so a lookalike can't hijack a site (evilnotion.so
// never yields notion.so), and a multi-label host never tests its bare TLD.
// Unknown / empty host -> undefined so the caller falls back to the bundle id.
export const resolvePresetForHostname = (
  hostname?: string | null,
): PresetId | undefined => {
  if (!hostname) return undefined;
  const labels = hostname.split(".");
  // Stop before the bare TLD of a multi-label host; the `, 1` floor still looks
  // up a single-label host (e.g. an intranet name) as-is instead of skipping it.
  const suffixCount = Math.max(labels.length - 1, 1);
  for (let i = 0; i < suffixCount; i++) {
    const preset = HOSTNAME_TO_PRESET.get(labels.slice(i).join("."));
    if (preset) return preset;
  }
  return undefined;
};

// Normalize user-typed website input. Returns null if the input
// doesn't look like a hostname; otherwise the canonical form we'll
// store (lowercase, no protocol, no path/query/fragment).
export const normalizeHostname = (raw: string): string | null => {
  let v = raw.trim().toLowerCase();
  if (!v) return null;
  v = v.replace(/^https?:\/\//, "");
  v = v.split("/")[0] ?? v;
  v = v.split("?")[0] ?? v;
  v = v.split("#")[0] ?? v;
  if (!v.includes(".") || /\s/.test(v)) return null;
  return v;
};
