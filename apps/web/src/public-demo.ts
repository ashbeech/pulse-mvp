// Concept: one explicit switch, set when the image is built. The Lab never guesses from a failed request,
// so a local fault can only show an error and never simulated numbers.
declare global {
  interface ImportMetaEnv {
    readonly VITE_PUBLIC_DEMO?: string;
  }
}

/** True only in the image built by `docker-compose.cloud.yml`, where the real Lab does not run. */
export const PUBLIC_DEMO = import.meta.env.VITE_PUBLIC_DEMO === 'true';
