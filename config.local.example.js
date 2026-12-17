/**
 * Optional local defaults for the AI features. Copy this file to config.local.js
 * (which is git-ignored) and fill in your key so you don't have to paste it into
 * the popup. Settings you save in the popup override these.
 *
 * WARNING: a key in this file can be read by anyone who has this folder or the
 * packed extension. Keep it out of git, don't share the folder, and rotate the key
 * when you're done.
 */
globalThis.DUDT_LOCAL_CONFIG = {
  provider: 'openai',
  model: 'gpt-6-luna',
  openaiKey: 'sk-...your key...',
  geminiKey: ''
};
