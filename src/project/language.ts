/**
 * The engine-written names and initialization prose that form part of a project, not the UI.
 * Each row is English, Czech and French. Named slots are filled by the engine, never translated.
 */
const PROJECT_TEXT = {
    initialize: [
        'Transform the project according to the initial specification',
        'Připravit projekt podle úvodního zadání',
        'Préparer le projet selon le cahier des charges initial',
    ],
    initializeGoal: [
        'Transform this project according to the initial specification in {{spec}} and its linked assets. Preserve the original specification; create or adapt the project content, agents, checks and follow-up tasks needed to fulfill it.',
        'Připrav projekt podle úvodního zadání v {{spec}} a jeho příloh. Původní zadání zachovej. Vytvoř nebo uprav obsah projektu, agenty, kontroly a navazující úkoly potřebné k jeho splnění.',
        'Prépare le projet selon le cahier des charges initial dans {{spec}} et ses pièces jointes. Conserve le cahier des charges original et crée ou adapte le contenu, les agents, les vérifications et les tâches nécessaires.',
    ],
    preserveBrief: [
        "The linked specification is the source of the user's intent: read it in full, keep it unchanged, and write any additional specifications or other project files next to it instead of replacing it.",
        'Odkazované zadání vyjadřuje záměr uživatele. Přečti ho celé, neměň ho a další specifikace nebo soubory projektu ukládej vedle něj.',
        "Le cahier des charges lié exprime l'intention de l'utilisateur. Lis-le en entier, conserve-le à l'identique et place toute nouvelle spécification ou tout autre fichier à côté, sans le remplacer.",
    ],
    initializeAgents: [
        "No sample roles were created for this agenda: create the specialist agents it actually needs in {{agents}} (each with a clear {{role}} and useful {{team}} relationships), add them to Chatter's {{team}}, and set {{routing}} in {{config}} to the most suitable specialist when the default Developer does not exist. Keep every agent the project already has.",
        'Projekt nemá ukázkové role. V {{agents}} vytvoř potřebné specialisty, každému stanov jasné {{role}} a užitečné vztahy {{team}}. Přidej je do {{team}} agenta Chatter. Pokud výchozí Developer neexistuje, nastav {{routing}} v {{config}} na nejvhodnějšího specialistu. Všechny existující agenty zachovej.',
        "Aucun rôle d'exemple n'a été créé. Crée les spécialistes nécessaires dans {{agents}}, avec des {{role}} clairs et des relations {{team}} utiles. Ajoute-les au {{team}} de Chatter. Si le Developer par défaut n'existe pas, attribue {{routing}} dans {{config}} au spécialiste le plus adapté. Conserve tous les agents existants.",
    ],
    review: [
        'Review the initialized project',
        'Zkontrolovat připravený projekt',
        'Vérifier le projet initialisé',
    ],
    blankBrief: [
        'The initial specification {{spec}} is intentionally blank, so do not invent a project purpose.',
        'Úvodní zadání {{spec}} je záměrně prázdné. Nevymýšlej účel projektu.',
        "Le cahier des charges initial {{spec}} est volontairement vide. N'invente pas de but au projet.",
    ],
    reviewGoal: [
        'Perform a small project-local readiness review: inspect the initialized project and record a short summary in {{report}} (what the project contains, how it is validated, anything incomplete or risky).',
        'Proveď krátkou kontrolu připravenosti projektu. Do {{report}} zapiš, co projekt obsahuje, jak se ověřuje a co je neúplné nebo rizikové.',
        "Vérifie brièvement l'état du projet. Indique dans {{report}} ce qu'il contient, comment le valider et les points incomplets ou risqués.",
    ],
    reviewLimits: [
        'Preserve the original specification and existing content. Do not request extra credentials, deploy anything or cause external effects.',
        'Zachovej původní zadání a existující obsah. Nežádej další přihlašovací údaje, nic nenasazuj a neprováděj akce mimo projekt.',
        "Conserve le cahier des charges original et le contenu existant. Ne demande pas d'identifiants supplémentaires, ne déploie rien et ne produis aucun effet externe.",
    ],
    assignment: ['Assign routing: {{task}}', 'Naplánovat provedení úkolu: {{task}}', 'Planifier l’exécution de la tâche : {{task}}'],
    learnTask: ['Learn from: {{task}}', 'Poučit se z úkolu: {{task}}', 'Tirer les leçons de la tâche : {{task}}'],
    learnChat: ['Learn from chat: {{chat}}', 'Poučit se z chatu: {{chat}}', 'Tirer les leçons de la conversation : {{chat}}'],
    goalEnquiry: ['Goal enquiry: {{agent}}', 'Prověřit další práci pro agenta {{agent}}', 'Déterminer les prochaines tâches pour {{agent}}'],
    newChat: ['{{agent}}: new chat', 'Nový chat s agentem {{agent}}', 'Nouvelle conversation avec {{agent}}'],
    discussBrief: ['Project brief discussion', 'Probrat souhrn projektu', 'Discuter du bilan du projet'],
    consultChat: ['Consultation: {{from}} with {{to}} for {{chat}}', 'Konzultace k chatu {{chat}} mezi agenty {{from}} a {{to}}', 'Consultation de {{from}} avec {{to}} à propos de {{chat}}'],
    consultTask: ['Consultation: {{from}} with {{to}} on {{task}}', 'Konzultace k úkolu {{task}} mezi agenty {{from}} a {{to}}', 'Consultation de {{from}} avec {{to}} sur {{task}}'],
    asks: ['{{agent}} asks: {{question}}', 'Agent {{agent}} se ptá: {{question}}', '{{agent}} pose une question : {{question}}'],
    assignmentGoal: [
        "Choose the responsible agent and the concrete execution (harness, model, thinking level, endpoint) of {{task}}. Promptbook writes the decision into that task's TASK AGENT and single MODEL.",
        "Pro úkol {{task}} vyber odpovědného agenta, harness, model, úroveň uvažování a koncový bod. Promptbook zapíše rozhodnutí do TASK AGENT a jediného MODEL daného úkolu.",
        "Choisis l’agent responsable et les paramètres d’exécution (harness, modèle, niveau de raisonnement, point d’accès) de {{task}}. Promptbook inscrit ce choix dans TASK AGENT et l’unique MODEL de la tâche.",
    ],
    learnTaskGoal: [
        "Review how {{agent}} performed {{task}} and improve {{path}} where the available evidence justifies it and its learning permission allows. Making no change is a valid result.",
        "Prověř, jak agent {{agent}} splnil úkol {{task}}. Uprav {{path}} jen tam, kde to odůvodňují zjištění a dovolují pravidla učení. I výsledek beze změny je v pořádku.",
        "Examine comment {{agent}} a exécuté {{task}} et améliore {{path}} si les éléments disponibles le justifient et si les règles d’apprentissage l’autorisent. Ne rien changer est aussi un résultat valable.",
    ],
    learnChatGoal: [
        "In the chat {{chat}}, the user corrected {{agent}} or stated a lasting project-specific preference: \"{{note}}\". Review the chat and improve {{path}} where the conversation justifies it and its learning permission allows. Making no change is a valid result.",
        "V chatu {{chat}} uživatel opravil agenta {{agent}} nebo uvedl trvalou preferenci pro projekt: „{{note}}“. Projdi chat a uprav {{path}} jen tam, kde to konverzace odůvodňuje a dovolují pravidla učení. I výsledek beze změny je v pořádku.",
        "Dans la conversation {{chat}}, l’utilisateur a corrigé {{agent}} ou indiqué une préférence durable pour le projet : « {{note}} ». Consulte la conversation et améliore {{path}} si elle le justifie et si les règles d’apprentissage l’autorisent. Ne rien changer est aussi un résultat valable.",
    ],
    goalEnquiryGoal: ["Decide whether {{agent}}'s goals justify new work now, and record any useful tasks.","Posuď, zda z cílů agenta {{agent}} vyplývá nová práce, a zapiš užitečné úkoly.","Détermine si les objectifs de {{agent}} appellent de nouvelles actions et consigne les tâches utiles."],
    healthCheck: ["Project health check","Prověřit stav projektu","Vérifier l’état du projet"],
    reconcileCores: ["Reconcile core agent template updates ({{agents}})","Sladit aktualizace šablon Core agentů ({{agents}})","Intégrer les mises à jour des modèles d’agents Core ({{agents}})"],
    repairRouter: ["Repair {{router}}'s execution setup","Opravit nastavení agenta {{router}}","Réparer la configuration de {{router}}"],
    repairExecution: ["Repair the execution requirements of {{task}}","Opravit požadavky na provedení úkolu {{task}}","Réparer les conditions d’exécution de {{task}}"],
    repairCheck: ["Repair the failing project check","Opravit neúspěšnou kontrolu projektu","Réparer la vérification du projet en échec"],
    syncConflict: ["Resolve the synchronization conflict with {{upstream}}","Vyřešit konflikt synchronizace s {{upstream}}","Résoudre le conflit de synchronisation avec {{upstream}}"],
} as const;

/** A localized template key for project content. @private Project language */
export type ProjectTextKey = keyof typeof PROJECT_TEXT;

/** The saved language tag and optional translations prepared for that language. @private Project language */
export type ProjectLanguage = {
    readonly tag: string;
    readonly translations?: Readonly<Partial<Record<ProjectTextKey, string>>>;
};

/** Named slots must survive translation without introducing new placeholders. */
const SLOT = /\{\{([a-z]+)\}\}/g;

/** Canonicalizes a language tag without tying it to the frontend's supported locales. @private Project language */
export function normalizeProjectLanguage(value: unknown): string | undefined {
    if (typeof value !== 'string' || value.length > 64 || !/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(value.trim())) return undefined;
    try {
        const tag = Intl.getCanonicalLocales(value.trim())[0];
        return tag && !/^(?:und|mul|zxx)(?:-|$)/.test(tag) ? tag : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Conservatively detects the language of a saved brief locally, for projects that have no naming result. Short,
 * code-only and mixed-language material does not set a default. The detector's scores express relative distance,
 * not probabilities; require a clear lead and reject confident disagreement within a longer brief.
 *
 * @private Project language
 */
export async function inferProjectLanguage(brief: string): Promise<ProjectLanguage | undefined> {
    const sample = brief.slice(0, 8000)
        .replace(/^[ \t]*([\x60~]{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm, ' ')
        .replace(/\x60[^\x60\r\n]*\x60/g, ' ')
        .replace(/!?\[([^\]\n]*)\]\(([^)\n]*)\)/g, (_link, label: string, url: string) => /(?:^|\/)_initial\//.test(url) ? ' ' : label)
        .replace(/https?:\/\/\S+|\S+@\S+/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if ((sample.match(/\p{L}/gu)?.length ?? 0) < 60) return undefined;
    const { francAll } = await import('franc');
    const detect = (text: string): string | undefined => {
        const [first, next] = francAll(text, { minLength: 45 });
        return first && first[0] !== 'und' && first[1] - (next?.[1] ?? 0) >= 0.095 ? normalizeProjectLanguage(first[0]) : undefined;
    };
    const tag = detect(sample);
    if (!tag) return undefined;
    for (const paragraph of sample.split(/(?<=[.!?。！？])\s+/u)) {
        if ((paragraph.match(/\p{L}/gu)?.length ?? 0) < 60) continue;
        const part = detect(paragraph);
        if (part && part !== tag) return undefined;
    }
    return { tag };
}

/** A human-readable language for the agent, preserving distinctions such as Brazilian Portuguese. @private Project language */
export function projectLanguageLabel(tag: string): string {
    return new Intl.DisplayNames('en', { type: 'language' }).of(tag) ?? tag;
}

/** Reads only recognized, single-line translations with the exact original slot names. @private Project language */
export function projectTranslations(value: unknown): ProjectLanguage['translations'] {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const translations: Partial<Record<ProjectTextKey, string>> = {};
    for (const key of Object.keys(PROJECT_TEXT) as ProjectTextKey[]) {
        const candidate = (value as Record<string, unknown>)[key];
        if (typeof candidate !== 'string' || !candidate.trim() || candidate.length > 1200 || /[\u0000-\u001f\u007f\u2028\u2029]/.test(candidate)) continue;
        const slots = (text: string): string => [...new Set([...text.matchAll(SLOT)].map((slot) => slot[1]))].sort().join(' ');
        if (slots(candidate) === slots(PROJECT_TEXT[key][0]) && !/[{}]/.test(candidate.replace(SLOT, ''))) translations[key] = candidate.trim();
    }
    return Object.keys(translations).length ? translations : undefined;
}

/** Reads the current language and ignores translations cached for a different setting. @private Project language */
export function projectLanguageOf(raw: Readonly<Record<string, unknown>>): ProjectLanguage | undefined {
    const tag = normalizeProjectLanguage(raw.language);
    if (!tag) return undefined;
    const pack = (raw.initialized as { readonly projectLanguage?: ProjectLanguage } | undefined)?.projectLanguage;
    const translations = pack?.tag === tag ? projectTranslations(pack.translations) : undefined;
    return { tag, ...(translations ? { translations } : {}) };
}

/** English source templates for the existing project-naming call, not another request. @private Project language */
export function projectTranslationSource(): Readonly<Record<ProjectTextKey, string>> {
    return Object.fromEntries(Object.entries(PROJECT_TEXT).map(([key, row]) => [key, row[0]])) as Record<ProjectTextKey, string>;
}

/** Formats project content without a model call, retaining English when no translation is available. @private Project language */
export function projectText(language: ProjectLanguage | undefined, key: ProjectTextKey, slots: Readonly<Record<string, string>> = {}): string {
    const row = PROJECT_TEXT[key];
    const base = language?.tag.split('-')[0];
    const template = base === 'cs' ? row[1] : base === 'fr' ? row[2] : base === 'en' ? row[0] : language?.translations?.[key] ?? row[0];
    return template.replace(SLOT, (slot, name: string) => slots[name] ?? slot);
}
