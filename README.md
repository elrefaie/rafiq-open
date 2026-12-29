# Rafiq

A personal assistant on Telegram plus a web UI: chat in English or Arabic, notes, reminders, expenses, news, and work tracking.

## Features
- Chat with tools: notes, reminders, expenses, web search.
- Web dashboard: chat, notes, reminders, expenses, service status, and user management.
- Scheduled reminders and news, plus a daily summary.
- Encrypted local secret vault (no keys in the code).

## Requirements
- Node.js 20+
- PostgreSQL 14+
- ffmpeg (optional, for voice generation)

## Setup
```bash
git clone https://github.com/elrefaie/rafiq-open.git
cd rafiq-open
npm install
cp .env.example .env      # then fill in your own values
psql "$DATABASE_URL" -f db/schema.sql
npm start
```

If your database was created before this change, run this once so old rows match the new default:

```sql
UPDATE expenses SET category = 'other' WHERE category = U&'\062A\0627\0646\064A';
```

## Environment variables
All values are yours to fill - the repository contains no keys. The full list is in `.env.example`; the main ones:

`DATABASE_URL` - `RF_TELEGRAM_BOT_TOKEN` - `RF_OWNER_TELEGRAM_ID` - `RF_PUBLIC_URL` - `RF_SESSION_SECRET` - `RF_GEMINI_API_KEY` - `RF_TIMEZONE`

## Tests
```bash
npm test    # needs an empty database
```

## License
MIT - use it and change it as you like.