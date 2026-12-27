// The tool set. Every tool has a clear schema for the model.
import { logger } from '../logger.js';
import { setReminder } from './reminders.js';
import { notesTool } from './notes.js';
import { monjazTool } from './monjaz.js';
import { summaryTool } from './summary.js';
import { videoTool } from './video.js';
import { codeTool, supportedLanguages } from './code.js';
import { repoTool } from './repo.js';
import { expenseTool } from './expenses.js';
import { settingsTool } from './settings.js';
import { manageTool } from './manage.js';
import { membersTool } from './members.js';
import { voiceTool } from './voice.js';
import { sendFileTool } from './files.js';
import { mergeEdit, proposeChange } from '../selfedit.js';
import { readLink } from './links.js';
import { webRequest } from './web-request.js';
import { vaultFill, vaultList, vaultSave, vaultUsageLog } from './vault.js';
import { whoIsTool } from './people.js';
import { formatSearch, webSearch } from './search.js';
import { forgetFact, listFacts, rememberFact } from '../facts.js';
import { imageTool } from './images.js';
import { editPhotoTool, cloudflareReady as imageEditReady } from './image-edit.js';
import { ready as githubReady } from '../github.js';
import { configuredProviders } from '../video/index.js';
import { checkQuota, recordUsage } from '../usage.js';
import { changesTool } from './changes.js';

const definitions = [
  {
    name: 'make_image',
    description: 'Generates a new image from a text description and sends it to the user on Telegram. This is generation from words only. If the user wants to edit a photo they sent, use the edit_photo tool, not this one.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'a detailed description of the image' },
        width: { type: 'integer', description: 'width in pixels (256-1536)' },
        height: { type: 'integer', description: 'height in pixels (256-1536)' },
        caption: { type: 'string', description: 'a short caption sent with the image' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'edit_photo',
    description:
      'Edits a photo the user sent earlier (within the last half hour) as described: clothes, background, lighting, style, without changing who the person is. It takes the last photo as a reference and returns the edited image in the chat. Use it when they say "edit my photo", "change the clothes" or "make it night" and they have sent a photo. If it returns an error, tell them plainly that you cannot edit this photo.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'a detailed description of the edit wanted, keeping the person appearance' },
        caption: { type: 'string', description: 'a short caption sent with the image' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'send_file',
    description:
      'Sends a file to the user on Telegram as a document. Allowed: pdf, docx, xlsx, csv, txt, md, json, png, jpg, zip - up to 45 MB. Put the text content in content when the file is text, or pass the path of a file inside the temporary files folder.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'the file name with its extension, for example notes.md' },
        content: { type: 'string', description: 'the file content when it is text (txt/md/csv/json)' },
        path: { type: 'string', description: 'the path of a file inside the temporary files folder' },
      },
      required: ['name'],
    },
  },
  {
    name: 'send_voice',
    description:
      'Sends a voice note read from text. Use it when the user says "send me a voice note" or "say that in your voice", or when the reply would work better heard than read.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'the text to be spoken, up to 1200 characters' },
      },
      required: ['text'],
    },
  },
  {
    name: 'self_edit',
    description:
      'Owner only: edits Rafiq own code. The edit goes up on a branch and opens a PR for review, and nothing merges by itself. Send the full file content after the edit. Only certain files are allowed (tools, web pages, news, jobs, status, summaries), and any security, settings or permissions file is forbidden.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['propose', 'merge'],
          description: 'propose (default) opens a PR with an edit, merge merges an open edit once the tests pass',
        },
        id: { type: 'integer', description: 'the open edit id (for a merge)' },
        summary: { type: 'string', description: 'a short description of the edit' },
        files: {
          type: 'array',
          description: 'one file or at most two, each with its path and full content after the edit',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'the file path from the repo root, for example src/tools/notes.js' },
              content: { type: 'string', description: 'the full file content after the edit' },
            },
            required: ['path', 'content'],
          },
        },
      },
      required: ['summary', 'files'],
    },
  },
  {
    name: 'members',
    description:
      'Owner only: lists the members and their usage today, suspends or restores a member, and removes a member after a confirmation. Use it when the owner asks about the members or wants to suspend someone.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'usage', 'errors', 'suspend', 'activate', 'remove'],
          description: 'list for the members, usage for today usage, errors for the latest errors, suspend to suspend, activate to restore, remove to remove (sends a confirm button)',
        },
        id: { type: 'integer', description: 'the member id from the list' },
      },
      required: ['action'],
    },
  },
  {
    name: 'manage',
    description:
      'يعرض ويعدّل ويلغي التذكيرات والملاحظات بتاعة المستخدم اللي بيكلمك هو بس. استخدمه لما يقول «وريني تذكيراتي وملاحظاتي» أو «عدّل التذكير ده» أو «امسح الملاحظة دي». الإلغاء والحذف بيبعتلهم زرار تأكيد قبل أي تنفيذ، فمتقولش إنها اتمسحت قبل ما يدوس.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'edit', 'cancel'],
          description: 'list to show, edit to change, cancel to cancel or delete (sends a confirm button)',
        },
        kind: {
          type: 'string',
          enum: ['reminder', 'note', 'all'],
          description: 'the kind: reminder or note, and all to show only',
        },
        id: { type: 'integer', description: 'the reminder or note id from the list' },
        text: { type: 'string', description: 'the new reminder text' },
        title: { type: 'string', description: 'the new note title' },
        body: { type: 'string', description: 'the new note body' },
        when: { type: 'string', description: 'the new reminder time in natural language (tomorrow 9am, for example)' },
      },
      required: ['action'],
    },
  },
  {
    name: 'remember_fact',
    description:
      'يحفظ حقيقة ثابتة عن المستخدم (شغله، مواعيده، تفضيلاته، أسماء مهمة) عشان تفضل معاك في كل محادثة. استخدمه لما يقول «افتكر إن…» أو يقول حاجة عن نفسه تستاهل تتفتكر.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['remember', 'forget', 'list'], description: 'remember to store, forget to drop, list to show what is stored' },
        fact: { type: 'string', description: 'the fact in one clear sentence, for example: work starts at 9am' },
      },
      required: ['action'],
    },
  },
  {
    name: 'my_tasks',
    description:
      'التزامات صاحبك من الاجتماعات المسجلة: يعرض اللي لسه مفتوح (action=list) أو يقفل التزام خلص (action=done مع id). استخدمها لما يسأل «إيه اللي عليّا؟» أو «مهامي» أو «قفلت كذا».',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'list or done' },
        id: { type: 'integer', description: 'the commitment id to close' },
      },
      required: ['action'],
    },
  },
  {
    name: 'web_search',
    description:
      'بحث ويب حقيقي بيرجّع نتائج حديثة بلينكات ومقتطفات. استخدمه لأي سؤال عن حاجة حالية (أسعار، أخبار، شركات، وظائف، إصدارات) بدل التخمين.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'the search words' },
        max_results: { type: 'integer', description: 'how many results (1-8, default 5)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'read_link',
    description:
      'يقرا أي لينك (مقال، صفحة منتج، إعلان، شروط) وبيرجّع نص الصفحة عشان تلخصه أو تستخرج منه أرقام وشروط. استخدمه لما المستخدم يبعت رابط أو يقول "اقرا اللينك ده".',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'the full link, for example https://example.com/page' },
      },
      required: ['url'],
    },
  },
  {
    name: 'web_request',
    description:
      'طلب HTTP مباشر من سيرفر رفيق (GET أو POST بفورم) مع حفظ الكوكيز لكل موقع. استخدمه للبوابات المحمية اللي محتاجة تسجيل دخول: ابعت يوزر وباسورد على فورم الدخول، وبعدها افتح الصفحة الداخلية بنفس الجلسة. بيرجّع كود الحالة وعنوان الصفحة والعنوان النهائي بعد التحويلات، وكمان forms: الفورم وحقول الإدخال بأسمائها (باسورد من غير قيمة) عشان تبعت الـPOST صح. لو بعت form من غير method، الأداة تعتبرها تسجيل دخول: تقرا الفورم وتكمّل الـPOST على action الصفحة بنفس الجلسة (بالحقول المخفية والـchecksum) وترجّع action النهائي في chain. لو عايز تتحكم يدوي، ابعت submit_form:false.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'the full http or https URL' },
        method: { type: 'string', description: 'GET (default) or POST' },
        form: { type: 'object', description: 'حقول الفورم لما تكون POST، مثال {"username":"admin","password":"..."}' },
        submit_form: { type: 'boolean', description: 'لو true: الأداة تقرا الفورم في الصفحة وتابع الـPOST على طول بنفس الجلسة (الحقول المخفية والـchecksum بتاعت الصفحة نفسها). استخدمها لتسجيل الدخول.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'who_is',
    description:
      'معرفة الأشخاص — دي مصدرك الوحيد لأي كلام عن شخص. قبل أي رد فيه اسم شخص لازم تناديها الأول، وممنوع تقول «مش عارف» أو تجاوب من دماغك من غير ما تناديها. بترجّع مين فلان، علاقته بصاحبك، شخصيته، آخر تواصل، وإزاي تتعامل معاه. استخدمها في أي سؤال عن شخص («مين فلان؟»، «إيه حكايته؟»، «إزاي أكلمه؟»، «رن على فلان»). لو رجّعت أكتر من احتمال، اسأل «أنهي فلان؟» واذكر الاحتمالات — متختارش لوحدك. لو رجعت found:false قول إنك متعرفهوش ومتخترعش.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'اسم الشخص (كامل أو جزء) أو رقم تليفونه' },
      },
      required: ['name'],
    },
  },
  {
    name: 'vault_save',
    description:
      'بيخزّن باسورد في خزنة رفيق المشفّرة. استخدمها لما صاحبك يكتب باسورد في الشات أو يقول «احفظ الباسورد». الباسورد بيتشفر ومش بيرجع في أي رد. رد على صاحبك بعدها بجملة واحدة: «اتخزن، مش هيتعرض تاني.»',
    parameters: {
      type: 'object',
      properties: {
        site: { type: 'string', description: 'الموقع أو الدومين، مثال htsgroup.net' },
        username: { type: 'string', description: 'اليوزر' },
        password: { type: 'string', description: 'الباسورد نفسه' },
        notes: { type: 'string', description: 'ملاحظات اختيارية' },
      },
      required: ['site', 'password'],
    },
  },
  {
    name: 'vault_list',
    description:
      'بيعرض مدخلات الخزنة من غير باسوردات: الموقع واليوزر وآخر استخدام. استخدمها لما يسأل «إيه اللي محفوظ عندك؟».',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'vault_fill',
    description:
      'بيدخل على موقع محفوظ في الخزنة ويعبّي اليوزر والباسورد في فورم الدخول مباشرة، من غير ما الباسورد يظهر في أي رد. استخدمها بدل ما تطلب من صاحبك الباسورد.',
    parameters: {
      type: 'object',
      properties: {
        site: { type: 'string', description: 'الموقع المحفوظ، مثال htsgroup.net' },
        url: { type: 'string', description: 'رابط صفحة الدخول لو مختلف عن https://<site>' },
        extra: { type: 'object', description: 'حقول زيادة تتبعت مع الفورم (زي company)' },
      },
      required: ['site'],
    },
  },
  {
    name: 'vault_usage',
    description: 'سجل استخدامات الخزنة: الموقع، الوقت، نجح ولا فشل.',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'number', description: 'عدد الصفوف، افتراضي ٢٠' } },
    },
  },
  {
    name: 'settings',
    description:
      'بيغيّر تفضيلات المستخدم: لغة التطبيق (ar/en) أو الثيم (light/dark). استخدمه لما يقول «خليها عربي» أو «عايز الوضع الليلي» أو «خلي الواجهة إنجليزي».',
    parameters: {
      type: 'object',
      properties: {
        lang: { type: 'string', enum: ['ar', 'en'], description: 'لغة واجهة الموقع' },
        theme: { type: 'string', enum: ['light', 'dark'], description: 'ثيم الموقع' },
      },
    },
  },
  {
    name: 'log_expense',
    description:
      'يسجّل مصروف المستخدم (مثال: "صرفت ٢٥٠ بنزين"). بيبعت زرار تأكيد قبل الحفظ، فمتحفظش حاجة نهائيًا من غير موافقته. لو المستخدم بعت صورة إيصال أو فاتورة أو سكرين تحويل (إنستاباي/فودافون كاش/محفظة): استخرج المبلغ والتاريخ واسم المحل/المستلم والفئة من الصورة واستخدم الأداة، وحط اسم المحل في note والتاريخ في spent_at. لو بعت فويس أو كلام بأرقام بالحروف ("واحد اتنين تلاتة" = 123، "مية وخمسين" = 150) حوّلها لأرقام الأول. لو الرسالة فيها كذا مصروف، نادي الأداة مرة لكل واحد. لو الفئة مش واضحة استخدم "تاني" — رفيق هيسأله بعدها «ده مصروف إيه؟". وللتقرير الشهري استخدم action=report.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['log', 'report'], description: 'log للتسجيل، report للتقرير الشهري' },
        amount: { type: 'number', description: 'المبلغ بالجنيه، مثال 250' },
        category: {
          type: 'string',
          description: 'الفئة: بنزين، مواصلات، أكل، فواتير، صيانة، تسوق، صحة، تعليم، ترفيه، شغل، تحويلات، تاني',
        },
        note: { type: 'string', description: 'تفصيلة صغيرة، مثال: بنزين العربية' },
        month: { type: 'string', description: 'للتقرير: الشهر بصيغة YYYY-MM، ولو مش موجود يبقى الشهر الحالي' },
        spent_at: { type: 'string', description: 'تاريخ المصروف YYYY-MM-DD لو معروف (مثلًا من صورة إيصال)، وإلا سيبه فاضي' },
      },
    },
  },
  {
    name: 'set_reminder',
    description:
      'يسجّل تذكير ويبعتله رسالة على تليجرام في الوقت المحدد. استخدمه لأي طلب فيه "فكرني" أو موعد.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'نص التذكير زي ما هيتبعت، مثال: اتصل بمحمد سامي' },
        when: {
          type: 'string',
          description:
            'الوقت بالعامية أو ISO، مثال: "بعد 10 دقايق"، "بكرة الساعة 9 الصبح"، "2026-12-17T09:00"',
        },
        minutes_from_now: {
          type: 'integer',
          description: 'بديل للوقت: عدد الدقايق من دلوقتي (استخدمه لو الوقت نسبي وواضح).',
        },
      },
      required: ['text'],
    },
  },
  {
    name: 'automations', description: 'يظبط أوتوميشن متكرر: رسالة بتتبعت لوحدها كل يوم أو كل أسبوع في وقت محدد بتوقيت المستخدم. استخدمه لما يقول «كل يوم الصبح ابعتلي كذا» أو «كل جمعة فكرني بكذا».', parameters: { type: 'object', properties: { action: { type: 'string', enum: ['create', 'create_prompt', 'list', 'delete'], description: 'create إنشاء، list عرض، delete حذف' }, title: { type: 'string', description: 'اسم قصير للأوتوميشن' }, message: { type: 'string', description: 'النص اللي هيتبعت في الميعاد' }, every: { type: 'string', enum: ['daily', 'weekly'], description: 'كل يوم ولا كل أسبوع' }, at_time: { type: 'string', description: 'الوقت بنظام ٢٤ ساعة زي 08:00 أو 20:30' }, weekday: { type: 'integer', description: 'يوم الأسبوع لو weekly: 0=الأحد و6=السبت' }, trigger: { type: 'string', enum: ['time', 'expense'], description: 'time للميعاد، expense لما يسجل مصروف' }, keyword: { type: 'string', description: 'الكلمة اللي تشغّل الأوتوميشن لما المستخدم يكتبها في رسالته' }, id: { type: 'integer', description: 'رقم الأوتوميشن للحذف' } }, required: ['action'] }, }, { name: 'notes',
    description: 'يحفظ ملاحظة جديدة أو يبحث في الملاحظات القديمة.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['save', 'search'], description: 'save للحفظ، search للبحث' },
        title: { type: 'string', description: 'عنوان قصير للملاحظة (للحفظ)' },
        body: { type: 'string', description: 'نص الملاحظة (للحفظ)' },
        tags: { type: 'array', items: { type: 'string' }, description: 'كلمات مفتاحية للبحث بعدين' },
        query: { type: 'string', description: 'كلمة أو جملة البحث (للبحث)' },
      },
      required: ['action'],
    },
  },
  {
    name: 'monjaz',
    description:
      'مُنجَز: تاسكات شغل HTS (OCC، DTB، الأرشيف، كاردات يقين، سوهاج، سيرفر الداتابيز) ونقاط كل تاسك ونسبة إنجازه. استخدمه لما يقول «خلصنا كذا وناقص كذا» أو يسأل «وصلنا فين في تاسك كذا». النسبة بتتحسب لوحدها من النقط.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'update'], description: 'list يعرض الحالة والنسب، update يحدّث نقاط تاسك' },
        task: { type: 'string', description: 'اسم التاسك أو مشروعه زي OCC أو DTB أو الأرشيف' },
        items: {
          type: 'array',
          description: 'النقط اللي اتغيرت. done=true خلصت، done=false لسه ناقصة.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'نص النقطة زي ما المستخدم قالها' },
              done: { type: 'boolean', description: 'خلصت ولا لسه' },
            },
            required: ['title', 'done'],
          },
        },
        add: { type: 'boolean', description: 'لو false متضيفش نقطة مش موجودة، بلّغ إنها مش لاقية. الافتراضي يضيفها.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'make_video',
    description:
      'يعمل فيديو قصير من وصف ويرجّعه في الشات نفسه. provider=fablun: مشهد حقيقي من الوصف، ٥ ثواني، 480p (أو صورة كأول فريم). provider=json2video: بيركّب فيديو من النص كعناوين، من ٣ لـ ٦٠ ثانية، full-hd، بس مش توليد مشاهد. provider=siliconflow: مشهد من وصف، ٥ لـ ١٥ ثانية، 768p، بس استخدام شخصي فقط: شروطهم بتمنع الاستخدام التجاري، فمتقترحوش لفيديو هينشر على قناة أو يتكسب منه. استخدمه لما يطلب فيديو أو مشهد متحرك.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['make', 'status'],
          description: 'make يعمل فيديو جديد، status يتابع مهمة قديمة بـ id',
        },
        prompt: {
          type: 'string',
          description: 'وصف المشهد (الإنجليزي بيدي نتيجة أحسن في فابلن)، أو النص اللي يظهر في الفيديو.',
        },
        provider: {
          type: 'string',
          enum: ['fablun', 'json2video', 'siliconflow'],
          description: 'فاضي = فابلن لو متظبط، وبعده JSON2Video وبعده سيليكون فلو.',
        },
        seconds: {
          type: 'integer',
          description: 'المدة بالثواني. فابلن: ٥ أو ١٠ أو ١٢. سيليكون فلو: ٥ لـ ١٥. JSON2Video: لحد ٦٠.',
        },
        image_url: {
          type: 'string',
          description: 'لينك صورة عامة تبدأ بيها الفيديو (فابلن وسيليكون فلو).',
        },
        id: { type: 'string', description: 'رقم المهمة لمتابعة الرندر (مع action=status).' },
      },
      required: [],
    },
  },
  {
    name: 'run_code',
    description: `يشغّل كود في بيئة معزولة برّه السيرفر ويرجّع اللي طلعه. استخدمه لما تحتاج تتأكد إن الكود بيشتغل فعلاً بدل التخمين. اللغات: ${supportedLanguages().join('، ')}. مفيش نت جوه البيئة، ومفيش ملفات بتفضل بعد التشغيل.`,
    parameters: {
      type: 'object',
      properties: {
        language: { type: 'string', description: 'python، javascript، typescript، java، c، cpp، go، ruby، php، bash' },
        code: { type: 'string', description: 'الكود كامل، من غير أي شرح حواليه' },
        stdin: { type: 'string', description: 'مدخلات البرنامج لو محتاج' },
      },
      required: ['language', 'code'],
    },
  },
  {
    name: 'repo',
    description:
      'يشتغل على مستودع جيت هاب واحد: list وread لقراءة الملفات، branch يعمل فرع جديد من الأساسي، write يكتب ملف على الفرع، pr يفتح pull request، status وlogs لمتابعة التستات. ممنوع الكتابة على الفرع الأساسي — كل شغل على فرع rafiq/ وبعدها PR صاحب المستودع هو اللي بيدمجه.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'read', 'branch', 'write', 'pr', 'status', 'logs'],
        },
        path: { type: 'string', description: 'مسار الملف أو المجلد جوه المستودع' },
        ref: { type: 'string', description: 'فرع أو كوميت للقراءة منه' },
        branch: { type: 'string', description: 'اسم فرع الشغل، لازم يبدأ بـ rafiq/' },
        from: { type: 'string', description: 'الفرع اللي نبدأ منه (افتراضي الأساسي)' },
        content: { type: 'string', description: 'محتوى الملف كامل (write)' },
        message: { type: 'string', description: 'رسالة الكوميت' },
        title: { type: 'string', description: 'عنوان الـPR' },
        body: { type: 'string', description: 'وصف الـPR' },
        run_id: { type: 'integer', description: 'رقم التشغيل (logs)' },
      },
      required: ['action'],
    },
  },
  {
    name: 'my_changes',
    description: 'سجل التغييرات الحقيقية اللي رفيق عملها في نفسه: آخر التحسينات اللي اتدمجت واتنشرت بتواريخها. استخدمها لما حد يسأل «طورت نفسك في إيه؟».',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'integer', description: 'عدد التغييرات (١ لـ١٢، افتراضي ٦)' } },
    },
  },
  {
    name: 'daily_summary',
    description: 'يعمل ملخص لليوم: المحادثة والملاحظات والتذكيرات اللي حصلت النهاردة.',
    parameters: { type: 'object', properties: {} },
  },
];

// أدوات بتصرف من رصيد مدفوع أو ليها مخاطرة أكبر: للمالك بس.
// أي عضو تاني (زي مسؤول المصنع) بيشوف الأدوات التانية وبس، ولو حاول ينده
// الأداة دي بالاسم بياخد رفض.
const OWNER_ONLY = new Set(['monjaz', 'make_image', 'web_search', 'make_video', 'run_code', 'repo', 'members', 'self_edit', 'my_changes', 'web_request', 'vault_save', 'vault_list', 'vault_fill', 'vault_usage', 'who_is']);

export const toolDefinitions = definitions;

// أداة مش متظبطة (مفيش مفتاح) متتعرضش على الموديل أصلاً بدل ما يفشل لما يستخدمها.
const NEEDS_SETUP = {
  make_video: () => configuredProviders().length > 0,
  repo: () => githubReady(),
  edit_photo: () => imageEditReady(),
};

export function toolDefinitionsFor(user) {
  const isOwner = user?.role === 'owner';
  return definitions.filter((tool) => {
    if (!isOwner && OWNER_ONLY.has(tool.name)) return false;
    const check = NEEDS_SETUP[tool.name];
    return check ? check() : true;
  });
}

export function canUseTool(name, user) {
  return user?.role === 'owner' || !OWNER_ONLY.has(name);
}

// كل أداة بتصرف من مورد معيّن، وكل مورد له حصة يومية لكل مستخدم.
const TOOL_QUOTA = {
  web_search: 'searches',
  make_image: 'images',
  make_video: 'videos',
};

export async function runTool(name, args, ctx) { const guard = await import('../automation-context.js'); if (guard.isAutomation() && !guard.automationToolAllowed(name, args)) return { ok: false, error: 'التشغيل المجدول بيقرا بس: الأداة دي مش مسموحة جوه أوتوميشن.' };
  if (!canUseTool(name, ctx)) {
    return { ok: false, error: 'الأداة دي مش متاحة لحسابك.' };
  }
  const quotaKind = TOOL_QUOTA[name];
  if (quotaKind) {
    const quota = await checkQuota(ctx, quotaKind, ctx?.timezone);
    if (!quota.allowed) return { ok: false, error: quota.message };
    await recordUsage(ctx.id, quotaKind, ctx?.timezone);
  }
  try {
    switch (name) {
      case 'set_reminder':
        return await setReminder(args || {}, ctx);
      case 'monjaz': return await monjazTool(args || {}, ctx); case 'automations': return await automationsTool(args || {}, ctx); case 'notes':
        return await notesTool(args || {}, ctx);
      case 'my_changes':
        return changesTool(args, ctx);
      case 'daily_summary':
        return await summaryTool(args || {}, ctx);
      case 'make_video':
        return await videoTool(args || {}, ctx);
      case 'run_code':
        return await codeTool(args || {}, ctx);
      case 'repo':
        return await repoTool(args || {}, ctx);
      case 'settings':
        return await settingsTool(args || {}, ctx);
      case 'log_expense':
        return await expenseTool(args || {}, ctx);
      case 'manage':
        return await manageTool(args || {}, ctx);
      case 'send_voice':
        return await voiceTool(args || {}, ctx);
      case 'send_file':
        return await sendFileTool(args || {}, ctx);
      case 'members':
        return await membersTool(args || {}, ctx);
      case 'self_edit': {
        if (String(args?.action || 'propose') === 'merge') {
          const merged = await mergeEdit({ user: ctx, id: args?.id });
          if (!merged.ok) return merged;
          return {
            ...merged,
            text: `التستات نجحت (${merged.tests} تست في ${Math.round((merged.ms || 0) / 1000)} ثانية) ودمجت PR #${merged.pr_number}. هستنى النشر وأتأكد من /health.`,
          };
        }
        const result = await proposeChange({ user: ctx, summary: args?.summary, files: args?.files });
        if (!result.ok) return result;
        return {
          ...result,
          text: `جهزت التعديل على فرع ${result.branch} وفتحت PR #${result.pr_number}${result.pr_url ? `: ${result.pr_url}` : ''}\nالملفات: ${result.files.join(', ')}\nمحتاج موافقة المالك في جيت هاب، وبعد الدمج هتأكد إن الخدمة رجعت سليمة.`,
        };
      }
      case 'read_link':
        return await readLink(args?.url || '');
      case 'web_request': return await webRequest(args || {}, ctx);
      case 'vault_save': return await vaultSave(args || {}, ctx);
      case 'vault_list': return await vaultList(args || {}, ctx);
      case 'vault_fill': return await vaultFill(args || {}, ctx);
      case 'vault_usage': return await vaultUsageLog(args || {}, ctx);
      case 'who_is': return await whoIsTool(args || {}, ctx);
      case 'make_image':
        return await imageTool(args || {}, ctx);
      case 'edit_photo':
        return await editPhotoTool(args || {}, ctx);
      case 'remember_fact': {
        const action = String(args?.action || 'remember').toLowerCase();
        if (action === 'list') {
          const rows = await listFacts(ctx.id);
          return { ok: true, count: rows.length, text: rows.length ? rows.map((r) => `- ${r.fact}`).join('\n') : 'مفيش حقائق محفوظة لسه.' };
        }
        if (action === 'forget') {
          const removed = await forgetFact(ctx.id, args?.fact);
          return removed
            ? { ok: true, removed, text: 'شلتها من ذاكرتي.' }
            : { ok: false, error: 'مش لاقي الحقيقة دي عندي.' };
        }
        const saved = await rememberFact(ctx.id, args?.fact);
        if (!saved.ok) return saved;
        return {
          ...saved,
          text: saved.updated ? `حدّثت الحقيقة: ${saved.fact}` : `حفظتها: ${saved.fact}`,
        };
      }
      case 'my_tasks': {
        const { listOpenTasks, completeTask } = await import('../tasks.js');
        const action = String(args?.action || 'list').toLowerCase();
        if (action === 'done') {
          const ok = await completeTask(ctx.id, args?.id);
          return ok
            ? { ok: true, text: `قفلت الالتزام #${args?.id}.` }
            : { ok: false, error: 'مفيش التزام مفتوح بالرقم ده.' };
        }
        const rows = await listOpenTasks(ctx.id);
        if (!rows.length) return { ok: true, count: 0, text: 'مفيش التزامات مفتوحة عليك من الاجتماعات دلوقتي.' };
        return {
          ok: true,
          count: rows.length,
          tasks: rows,
          text: rows
            .map((r) => `#${r.id} ${r.text}${r.due_text ? ` (الموعد: ${r.due_text})` : ''}${r.meeting_title ? ` — من «${r.meeting_title}»` : ''}`)
            .join('\n'),
        };
      }
      case 'web_search': {
        const found = await webSearch({ query: args?.query, maxResults: args?.max_results });
        if (!found.ok) return found;
        return { ...found, text: formatSearch(found) };
      }
      default:
        return { ok: false, error: `أداة غير معروفة: ${name}` };
    }
  } catch (err) {
    logger.error('tool execution failed', err, { source: 'tools.runTool', tool: name });
    return { ok: false, error: 'حصل خطأ داخلي في تنفيذ الأداة.' };
  }
}
// الأوتوميشن: المستخدم بيقول «كل يوم ٨ الصبح ابعتلي كذا» ورفيق بيسجله وينفذه في ميعاده.
async function automationsTool(args = {}, ctx) {
    const { createAutomation, listAutomations, deleteAutomation, describeAutomation } = await import('../automations.js');
    const action = String(args.action || '').toLowerCase();
    if (action === 'create_prompt') { const made = await (await import('../automations.js')).createPromptAutomation(ctx.id, { title: args.title, prompt: args.message, every: args.every, atTime: args.at_time, weekday: args.weekday }); return made.ok ? { ok: true, message: `تمام، ظبطت ${made.summary}` } : { ok: false, error: made.error }; } if (action === 'create') {
          if (String(args.trigger || '').toLowerCase() === 'expense') { const ex = await (await import('../automation-expense.js')).createExpenseAutomation(ctx.id, { title: args.title, message: args.message }); if (!ex.ok) return { ok: false, error: ex.error }; return { ok: true, message: `تمام، ظبطت ${ex.summary}`, automation: ex.automation }; }  if (String(args.keyword || '').trim()) { const kw = await (await import('../automation-keyword.js')).createKeywordAutomation(ctx.id, { title: args.title, message: args.message, keyword: args.keyword }); if (!kw.ok) return { ok: false, error: kw.error }; return { ok: true, message: `تمام، ظبطت ${kw.summary}`, automation: kw.automation }; }  const result = await createAutomation(ctx.id, {
                  title: args.title,
                  message: args.message,
                  every: args.every,
                  atTime: args.at_time,
                  weekday: args.weekday,
          });
          if (!result.ok) return { ok: false, error: result.error };
          return { ok: true, message: `تمام، ظبطت ${result.summary}`, automation: result.automation };
    }
    if (action === 'list') {
          const rows = await listAutomations(ctx.id);
          if (!rows.length) return { ok: true, message: 'مفيش أوتوميشن متسجل لسه.' };
          return { ok: true, message: rows.map((row) => `#${row.id} ${describeAutomation(row)}`).join('\n'), automations: rows };
    }
    if (action === 'delete') {
      const removed = await deleteAutomation(ctx.id, args.id);
          return removed ? { ok: true, message: 'اتشال.' } : { ok: false, error: 'مفيش أوتوميشن بالرقم ده.' };
    }
    return { ok: false, error: 'action لازم يكون create أو list أو delete.' };
}

