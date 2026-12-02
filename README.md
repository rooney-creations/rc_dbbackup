# 💾 FiveM Automatic Database Backup & Discord Webhook Uploader (`rc_dbbackup`)

A lightweight, zero-dependency server-side FiveM resource that automatically exports your MySQL/MariaDB database every 10 minutes (configurable), compresses the SQL dump (`.sql.gz`), uploads it to your Discord channel via Webhook with rich embeds, and automatically cleans up older backups in both Discord and local storage.

---

## ✨ Features

- ⏰ **Automatic Interval Backups**: Runs automatically every 10 minutes (configurable via `IntervalMinutes`).
- 🔌 **Pure Internal Exporter (`oxmysql` / `mysql-async`)**: Queries your database directly through FiveM's MySQL wrapper—**no `mysqldump` or `--allow-child-process` flags required**! Also supports `mysqldump` CLI as an optional engine.
- 📦 **Gzip Compression (`.sql.gz`)**: Compresses SQL dumps on-the-fly (80–95% size reduction) to stay well within Discord's 25MB upload limit.
- 💬 **Enhanced Discord Webhook Embeds**: Uploads the compressed `.sql.gz` attachment with a clean, structured embed showing:
  - Status & exact backup filename
  - Database name
  - Compressed file size
  - Execution duration
  - Trigger source (`Scheduled Timer`, `Server Startup`, `Server Console`, or `Player`)
  - Dynamic Discord timestamp & server hostname
- 🧹 **Discord Channel Auto-Purge (Max 15 Backups)**: Automatically tracks uploaded webhook messages and deletes the oldest ones from Discord whenever the channel exceeds `MaxDiscordBackups` (default: `15`).
- 🤫 **Silent Console Mode**: Keeps your server console clean—only logs `[rc_dbbackup] Database backup completed.` when a backup finishes.
- 🔍 **Auto-Detects Database Config**: Automatically parses `mysql_connection_string` from your `server.cfg` (supports both URI and key-value formats), with fallback to `config.js`.
- 🛡️ **On-Demand Admin Command**: Trigger manual backups anytime via `/backupdb` (in-game with ACE permission) or `backupdb` in the server console.

---

## 📸 Preview

![Discord Webhook Backup Preview](assets/preview.jpg)

---

## 🚀 Installation

1. Place the `rc_dbbackup` folder into your FiveM server's `resources` directory (e.g., `resources/[standalone]/rc_dbbackup`).
2. Open `config.yml` and paste your **Discord Channel Webhook URL** (and optional Bot Token / Channel ID):
   ```yaml
   WebhookURL: "https://discord.com/api/webhooks/YOUR_WEBHOOK_ID/YOUR_WEBHOOK_TOKEN"
   DiscordBotToken: ""
   ChannelID: ""
   ```
3. Open `config.js` to adjust timing (`IntervalMinutes`), `true`/`false` feature toggles (`BackupOnStartup`, `SilentConsole`, `Compression.enabled`, `LocalStorage.saveLocalCopy`, `Command.enabled`), and retention limits (`MaxDiscordBackups`).
4. Add the resource to your `server.cfg`:
   ```cfg
   ensure rc_dbbackup
   ```

---

## ⚙️ Configuration (`config.js`)

| Setting | Default | Description |
|---|---|---|
| `WebhookURL` | `"PASTE_YOUR_DISCORD_WEBHOOK_URL_HERE"` | Your Discord Channel Webhook URL |
| `IntervalMinutes` | `10` | Interval between automatic backups in minutes |
| `BackupOnStartup` | `true` | Runs an automatic backup 5 seconds after server start |
| `SilentConsole` | `true` | Silences verbose logs; only prints `Database backup completed.` |
| `MaxDiscordBackups` | `15` | Maximum backup messages to keep in Discord (older ones are auto-deleted) |
| `DiscordBotToken` | `""` | *(Optional)* Bot token to also purge pre-existing channel messages |
| `Engine` | `"auto"` | `"auto"`, `"oxmysql"` (no child_process needed), or `"mysqldump"` |
| `AutoDetectDatabase` | `true` | Automatically reads `mysql_connection_string` from `server.cfg` |
| `Compression.enabled` | `true` | Gzip compress dumps to `.sql.gz` |
| `LocalStorage.saveLocalCopy` | `true` | Keep local backup copies in `rc_dbbackup/backups/` |
| `LocalStorage.maxBackupsToKeep` | `15` | Maximum local backup files to keep |
| `Command.name` | `"backupdb"` | Command name (`/backupdb` in-game or `backupdb` in console) |

---

## 🛡️ Admin Permissions (ACE)

To allow staff or admins to run `/backupdb` in-game, add the following to your `server.cfg`:

```cfg
add_ace group.admin command.backupdb allow
```

> **Note:** The server console (txAdmin / terminal) can always run `backupdb` without ACE permissions.
