/** The only mailbox origin used by the built-in adapter. @private browser Wallet */
export const GMAIL_ORIGIN = 'https://mail.google.com';

/** Sender domains for known login origins whose mail is sent by their own service's root domain. */
const PROVIDER_SENDERS: Readonly<Record<string, string>> = { 'accounts.google.com': 'google.com' };

/** Mail evidence extracted in the trusted Gmail tab, not exposed to regular browser tools or the agent. @private browser Wallet */
export type LoginEmail = { readonly sender: string; readonly recipients: readonly string[]; readonly receivedAt: number; readonly subject: string; readonly text: string };

/** Limits sender discovery to the sign-in origin's own domain, never a site-supplied sender or arbitrary URL. @private browser Wallet */
export function loginSenderDomain(origin: string): string {
    const host = new URL(origin).hostname.toLowerCase();
    return PROVIDER_SENDERS[host] ?? host.replace(/^www\./, '');
}

/** A Gmail search still needs exact per-message recipient, sender, purpose and freshness checks before use. @private browser Wallet */
export function gmailLoginSearch(senderDomain: string, recipient: string, notBefore: number): string {
    return `from:(@${senderDomain}) to:"${recipient}" after:${Math.floor(notBefore / 1000)}`;
}

/** Finds one numeric sign-in code only when one current message supplies a unique value. @private browser Wallet */
export function selectLoginEmailCode(messages: readonly LoginEmail[], senderDomain: string, recipient: string, notBefore: number, now = Date.now()): string | undefined {
    const login = '(?:one[ -]time|verification|sign[ -]?in|log[ -]?in|security|ov[ěe][řr]ovac[íi]|p[řr]ihla[šs]ovac[íi]|bezpe[čc]nostn[íi])';
    const label = new RegExp(`(?:${login}\\s+(?:code|k[óo]d)|(?:code|k[óo]d)\\s+(?:for|to|pro)\\s+(?:your\\s+)?${login})`, 'iu');
    const values: string[] = [];
    for (const message of messages) {
        if (message.sender.toLowerCase().split('@').at(-1) !== senderDomain || !message.recipients.some((value) => value.toLowerCase() === recipient.toLowerCase())) continue;
        if (message.receivedAt < notBefore || message.receivedAt > now + 5_000 || !Number.isFinite(message.receivedAt)) continue;
        // Quoted, forwarded and reply content is not the newly issued challenge.
        if (/^(?:re|fw|fwd|odp|přep)\s*:/iu.test(message.subject) || /password (?:reset|recovery)|reset (?:your )?password|obnov[aei].{0,15}hesl/iu.test(message.subject)) continue;
        const content = `${message.subject}\n${message.text}`;
        if (!label.test(content)) continue;
        const possible = new Set<string>();
        // Common forms are "verification code is 123456" and "123456 is your verification code".
        const digits = '(?<![\\p{L}\\d])\\d{4,10}(?![\\p{L}\\d])';
        const after = new RegExp(`${label.source}[\\s:–—-]*(?:(?:is|je)\\s*)?[\\s:–—-]*(${digits})`, 'giu');
        const before = new RegExp(`(${digits})[\\s:–—-]*(?:(?:is|je)\\s*)?(?:(?:your|váš)\\s*)?${label.source}`, 'giu');
        for (const matched of [...content.matchAll(after), ...content.matchAll(before)]) possible.add(matched[1]!);
        // A body may present a code alone on its own line after stating the purpose in the subject.
        if (!possible.size && label.test(message.subject)) for (const matched of message.text.matchAll(/^\s*(\d{4,10})\s*$/gm)) possible.add(matched[1]!);
        if (possible.size > 1) return undefined;
        if (possible.size === 1) values.push([...possible][0]!);
    }
    return values.length === 1 ? values[0] : undefined;
}

/** Recognizes the exact signed-in Gmail account and its own mailbox path. Never opens an account picker. */
const MAILBOX = `
    const accountPath = location.origin === ${JSON.stringify(GMAIL_ORIGIN)} && /^\\/mail\\/u\\/\\d+\\/$/.test(location.pathname) ? location.pathname : undefined;
    const accountLabels = [...document.querySelectorAll('header a[href^="https://accounts.google.com/SignOutOptions"], a[href^="https://accounts.google.com/SignOutOptions"][aria-label]')].map((node) => node.getAttribute('aria-label') || '');
    const account = [...new Set(accountLabels.flatMap((label) => label.toLowerCase().match(/[a-z0-9._+-]+@[a-z0-9.-]+\\.[a-z]{2,}/g) || []))];
    const matchesMailbox = (recipient) => !!accountPath && account.length === 1 && account[0] === recipient.toLowerCase();
    const decodedHash = (hash) => decodeURIComponent(hash.replace(/\\+/g, ' '));
`;

/** Reads the correct already signed-in mailbox's stable index, without inspecting any message. @private browser Wallet */
export function gmailMailboxScript(recipient: string): string {
    return `(() => { ${MAILBOX} return matchesMailbox(${JSON.stringify(recipient)}) ? accountPath : null; })()`;
}

/** Only reads/clicks subject cells within Gmail's search results for the verified mailbox. @private browser Wallet */
export function gmailResultsScript(recipient: string, searchHash: string, row?: number): string {
    return `(() => {
        ${MAILBOX}
        if (!matchesMailbox(${JSON.stringify(recipient)}) || decodedHash(location.hash) !== decodedHash(${JSON.stringify(searchHash)})) return -1;
        const rows = [...document.querySelectorAll('[role="main"] tr .bog')].filter((element) => element.getClientRects().length);
        if (${row ?? -1} < 0) return rows.length;
        const chosen = rows[${row ?? -1}];
        if (!chosen) return -1;
        chosen.click();
        return rows.length;
    })()`;
}

/** Reads structured evidence of the messages in the current searched Gmail thread. @private browser Wallet */
export function gmailThreadScript(recipient: string, searchHash: string, notBefore: number): string {
    return `(() => {
        ${MAILBOX}
        if (!matchesMailbox(${JSON.stringify(recipient)}) || !decodedHash(location.hash).startsWith(decodedHash(${JSON.stringify(searchHash + '/')}))) return null;
        const subject = document.querySelector('[role="main"] h2.hP')?.innerText || '';
        const messages = [];
        for (const body of document.querySelectorAll('[role="main"] .a3s')) {
            if (!body.getClientRects().length) continue;
            const wrapper = body.closest('.adn');
            if (!wrapper) continue;
            const sender = wrapper.querySelector('.gD[email]')?.getAttribute('email');
            const recipients = [...wrapper.querySelectorAll('.g2[email]')].map((element) => element.getAttribute('email')).filter(Boolean);
            const date = wrapper.querySelector('time[datetime], .g3[title]');
            const timestamp = date?.getAttribute('datetime') || date?.getAttribute('title') || '';
            const precise = Date.parse(timestamp);
            const numericDate = /\\b(\\d{1,2})\\.\\s*(\\d{1,2})\\.\\s*(\\d{4}),?\\s+(\\d{1,2}):(\\d{2})(?::(\\d{2}))?/.exec(timestamp);
            const local = numericDate ? new Date(Number(numericDate[3]), Number(numericDate[2]) - 1, Number(numericDate[1]), Number(numericDate[4]), Number(numericDate[5]), Number(numericDate[6] || 0)).getTime() : NaN;
            let receivedAt = Number.isFinite(precise) ? precise : local;
            // Gmail commonly displays minute precision. The exact after: search makes that minute eligible, but
            // multiple candidate messages (including independently rendered ones in a thread) still decline automation.
            if (Number.isFinite(receivedAt) && !/:\\d{2}:\\d{2}/.test(timestamp) && receivedAt === Math.floor(${notBefore} / 60_000) * 60_000) receivedAt = ${notBefore};
            if (!sender || !recipients.length || !Number.isFinite(receivedAt)) continue;
            const unquoted = body.cloneNode(true);
            for (const quote of unquoted.querySelectorAll('.gmail_quote, .gmail_extra, blockquote, script, style')) quote.remove();
            const numbers = [...new Set([...unquoted.querySelectorAll('p, div, strong, b, span, td')].map((element) => (element.textContent || '').trim()).filter((value) => /^\\d{4,10}$/.test(value)))];
            messages.push({ sender, recipients, receivedAt, subject: subject.slice(0, 250), text: (unquoted.textContent || '').slice(0, 2000) + '\\n' + numbers.slice(0, 8).join('\\n') });
        }
        return messages;
    })()`;
}
