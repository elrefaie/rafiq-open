# رفيق · Rafiq

مساعد شخصي على تليجرام + واجهة ويب: محادثة بالعربي والإنجليزي، ملاحظات، تذكيرات، مصاريف، أخبار، وتقارير شغل.
A personal assistant on Telegram plus a web UI: bilingual chat (Arabic/English), notes, reminders, expenses, news, and work tracking.

## المميزات · Features
- محادثة بالعربي والإنجليزي مع أدوات (ملاحظات، تذكيرات، مصاريف، بحث).
- لوحة ويب: المحادثة، الملاحظات، التذكيرات، المصاريف، حالة الخدمة، وإدارة المستخدمين.
- تذكيرات وأخبار مجدولة، وملخص يومي.
- خزنة أسرار محلية مشفّرة (بدون أي مفاتيح في الكود).

## المتطلبات · Requirements
- Node.js 20+
- PostgreSQL 14+
- ffmpeg (اختياري، لتوليد الصوت)

## التشغيل · Setup
```bash
git clone https://github.com/elrefaie/rafiq-open.git
cd rafiq-open
npm install
cp .env.example .env      # ثم املأ القيم بنفسك · then fill in your own values
psql "$DATABASE_URL" -f db/schema.sql
npm start
```

## متغيرات البيئة · Environment variables
كل القيم بتحطها بنفسك — مفيش أي مفتاح في المستودع. الأسماء موجودة كاملة في `.env.example`، وأهمها:
All values are yours to fill — the repository contains no keys. Full list in `.env.example`, the main ones:

`DATABASE_URL` · `RF_TELEGRAM_BOT_TOKEN` · `RF_OWNER_TELEGRAM_ID` · `RF_PUBLIC_URL` · `RF_SESSION_SECRET` · `RF_GEMINI_API_KEY` · `RF_TIMEZONE`

## الاختبارات · Tests
```bash
npm test    # يحتاج قاعدة بيانات فاضية · needs an empty database
```

## الرخصة · License
MIT — استخدمه وعدّل عليه كما تحب · use and modify freely.
