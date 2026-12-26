// الأعضاء: قائمة المستخدمين وحالتهم، ورسالة الترحيب اللي بتوصل لأي حد داخل بكود
// دعوة. الإيقاف مش حذف: البيانات بتفضل مكانها والمستخدم بيتقفل من الدخول،
// والحذف المنطقي (removed) بيمنعه نهائيًا من غير ما نضيع تاريخه.
import { config } from './config.js';
import { query } from './db.js';
import { logger } from './logger.js';

export const MEMBER_STATUSES = ['active', 'pending', 'suspended', 'removed'];

export async function listMembers() {
  const { rows } = await query(
    `SELECT u.id, u.display_name, u.role, u.status, u.invite_code, u.created_at, u.last_seen_at,
            COALESCE(d.messages, 0) AS messages_today
       FROM users u
       LEFT JOIN usage_daily d
         ON d.user_id = u.id AND d.day = (now() AT TIME ZONE $1)::date
      ORDER BY u.id`,
    [config.timezone],
  );
  return rows;
}

export async function setMemberStatus(ownerId, memberId, status) {
  if (!MEMBER_STATUSES.includes(status)) return { ok: false, error: 'حالة غير معروفة.' };
  if (Number(memberId) === Number(ownerId)) {
    return { ok: false, error: 'مش هينفع تغيّر حالة حسابك انت.' };
  }
  const { rows } = await query(
    `UPDATE users SET status = $1
      WHERE id = $2 AND role <> 'owner'
      RETURNING id, display_name, role, status`,
    [status, memberId],
  );
  const member = rows[0];
  if (!member) return { ok: false, error: 'مفيش عضو بالرقم ده.' };
  logger.info('member status changed', {
    source: 'members.setStatus',
    member_id: member.id,
    status,
  });
  return { ok: true, member };
}

// رسالة أول مرة: بتقول للعضو الجديد هو عنده إيه، من غير ما تذكر حاجات مش متاحة له.
export function welcomeMessage(user) {
  const name = user?.display_name ? ` يا ${user.display_name}` : '';
  return [
    `أهلًا${name} 👋`,
    'أنا رفيق، مساعد المالك الشخصي. حسابك هنا مستقل: ملاحظاتك وتذكيراتك ومصاريفك بتاعتك انت لوحدك، والمالك مايشوفهاش.',
    '',
    'اللي أقدر أعمله معاك:',
    '• تذكيرات: «فكرني بكرة ٩ الصبح بأجدد اشتراك النت».',
    '• ملاحظات: «احفظ ملاحظة عن اجتماع المصنع».',
    '• مصاريف: «صرفت ٢٥٠ بنزين» — بيجيلك زرار تأكيد قبل الحفظ، وتقرير شهري.',
    '• إدارة: «وريني تذكيراتي وملاحظاتي» وتقدر تعدّل أو تلغي بأزرار تأكيد.',
    '• ملخص يومي لو حبيت.',
    '',
    'ابعت رسالة أو فويس أو صورة وأنا أرد عليك.',
  ].join('\n');
}
