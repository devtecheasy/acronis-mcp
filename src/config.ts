export interface Config {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  enableWrites: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const required = (name: string): string => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`Missing required environment variable ${name}`);
    return value;
  };

  const rawUrl = required("ACRONIS_BASE_URL");
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("ACRONIS_BASE_URL must be a full URL, for example https://eu2-cloud.acronis.com");
  }
  if (url.protocol !== "https:") {
    throw new Error("ACRONIS_BASE_URL must use https, because credentials are sent to it");
  }

  return {
    baseUrl: url.origin,
    clientId: required("ACRONIS_CLIENT_ID"),
    clientSecret: required("ACRONIS_CLIENT_SECRET"),
    enableWrites: env.ACRONIS_ENABLE_WRITES?.trim().toLowerCase() === "true",
  };
}
