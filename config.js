const Config = {
    // -------------------------------------------------------------
    // Discord Webhook Settings
    // -------------------------------------------------------------
    // Paste your Discord Channel Webhook URL here:
    WebhookURL: "PASTE_YOUR_DISCORD_WEBHOOK_URL_HERE",

    // Bot name & Avatar displayed on Discord
    WebhookName: "FiveM Database Backup",
    WebhookAvatar: "https://r2.fivemanage.com/pqluvZ4UzgMb74u4wE0Ei/rc500x500.png",

    // -------------------------------------------------------------
    // Schedule Settings
    // -------------------------------------------------------------
    // Interval between automatic backups in minutes (e.g., 10 for every 10 minutes)
    IntervalMinutes: 10,

    // Run a backup immediately when the resource starts or server reboots
    BackupOnStartup: true,

    // -------------------------------------------------------------
    // Console Logging Settings
    // -------------------------------------------------------------
    // If true, removes all intermediate console spam and logs ONLY "Database backup completed."
    SilentConsole: true,

    // -------------------------------------------------------------
    // Discord Channel Retention (Auto-Delete excess files from Discord)
    // -------------------------------------------------------------
    // Maximum number of backup files/messages to keep in the Discord channel.
    // If messages exceed this limit (e.g. 15), older backups are automatically deleted from Discord!
    MaxDiscordBackups: 15,

    // Optional: Discord Bot Token (Leave empty "" if you only use standard Webhook)
    // If provided, the script can also scan the channel and delete older pre-existing messages.
    DiscordBotToken: "",

    // -------------------------------------------------------------
    // Backup Engine
    // -------------------------------------------------------------
    // Options:
    // "auto"      - Automatically uses oxmysql/mysql-async (No child_process permissions required!)
    // "oxmysql"   - Pure internal FiveM export (Recommended for Linux/Pterodactyl/Zap-Hosting)
    // "mysqldump" - Uses external mysqldump CLI binary (requires FXServer --allow-child-process)
    Engine: "auto",

    // -------------------------------------------------------------
    // Database Connection Settings
    // -------------------------------------------------------------
    // Automatically detect connection string from server.cfg (GetConvar 'mysql_connection_string')
    // Supports oxmysql, mysql-async, ghmattimysql formats.
    AutoDetectDatabase: true,

    // Fallback or Manual Database Settings (Used if AutoDetectDatabase is false or convar not found)
    Database: {
        host: "127.0.0.1",
        port: 3306,
        user: "root",
        password: "",
        database: "es_extended" // Change to your database name
    },

    // -------------------------------------------------------------
    // mysqldump Binary Configuration (Only used if Engine is "mysqldump")
    // -------------------------------------------------------------
    // Examples:
    // Windows (XAMPP):        "C:/xampp/mysql/bin/mysqldump.exe"
    // Windows (MySQL Server): "C:/Program Files/MySQL/MySQL Server 8.0/bin/mysqldump.exe"
    // Linux:                  "/usr/bin/mysqldump" or "mysqldump"
    MysqldumpPath: "mysqldump",

    // -------------------------------------------------------------
    // Compression Settings (Gzip)
    // -------------------------------------------------------------
    // Standard Discord free webhook limit is 25MB.
    // Gzip compression (.sql.gz) drastically reduces file size by 80-95%
    Compression: {
        enabled: true,       // true: creates .sql.gz | false: creates raw .sql
        level: 9             // 1 (fastest) to 9 (maximum compression)
    },

    // -------------------------------------------------------------
    // Local Storage & Retention Policy
    // -------------------------------------------------------------
    LocalStorage: {
        saveLocalCopy: true,            // Keep a local copy in the resource's /backups directory
        backupDirectory: "backups",      // Directory name inside the resource folder
        maxBackupsToKeep: 15,           // Maximum number of local backup files to keep (older ones deleted)
        deleteAfterHours: 24            // Delete local backup files older than X hours (0 to disable)
    },

    // -------------------------------------------------------------
    // In-game & Console Command Settings
    // -------------------------------------------------------------
    Command: {
        enabled: true,
        name: "backupdb",                 // Command to trigger manual backup (e.g. /backupdb or console 'backupdb')
        acePermission: "command.backupdb" // ACE permission for in-game players (server console is always allowed)
    },

    // -------------------------------------------------------------
    // Discord Embed Customization
    // -------------------------------------------------------------
    DiscordEmbed: {
        colorSuccess: 0x2ecc71,           // Hex color for successful backup embed (#2ecc71 Green)
        colorError: 0xe74c3c,             // Hex color for failure embed (#e74c3c Red)
        title: "💾 Database Backup",
        includeServerName: true,          // Include server hostname in the embed
        includeFileSize: true,            // Include raw & compressed file size
        includeDuration: true,            // Include execution duration (e.g. 1.23s)
        footerText: "FiveM Auto Backup System"
    }
};

// Export configuration
if (typeof module !== 'undefined') {
    module.exports = Config;
}
