// Fixed knowledge about the account owner work: the company, its projects and its systems.
// This is injected into the prompt for the owner only (not members), so Rafiq understands any question
// about the company or one of its projects without inventing or asking from scratch.
export const OWNER_KNOWLEDGE = `
## Example company (template)
- Replace this block with your own company facts.
- Keep it short: who you work for, the systems, and the environments.
`;
