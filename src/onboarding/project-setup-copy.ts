/**
 * The English project setup copy shared by the engine's prompts and the standalone Console wizard.
 *
 * @private onboarding
 */
export const projectSetupCopy = {
    name: 'Project setup',
    introduction: {
        title: 'About your project',
        question: 'What would you like Promptbook to help you with?',
        placeholder: 'For example, “I’d like to review new enquiries each week and draft replies.”',
        emptyHint: 'You can continue without a description or files. Promptbook will set up a starter project.',
    },
    review: {
        title: 'Review your project setup',
        body: 'Promptbook will create your project, save what you shared, and give the Expert agent its first task.',
        confirm: 'Create and start project',
        editFolder: 'Edit folder',
    },
} as const;
