export const REMOTE_PROVIDERS = {
  openRouter: "OpenRouter",
  ollama: "Ollama",
  openAICompatible: "OpenAI Compatible",
} as const;

export type RemoteProvider =
  (typeof REMOTE_PROVIDERS)[keyof typeof REMOTE_PROVIDERS];

export const LANGUAGE_ENDPOINTS = [
  {
    value: "openai",
    label: "OpenAI",
    baseURL: "https://api.openai.com/v1",
    keyURL: "https://platform.openai.com/api-keys",
  },
  {
    value: "xindu",
    label: "Xindu",
    baseURL: "https://xindu.xyz/v1",
    keyURL: "https://xindu.xyz",
  },
];
