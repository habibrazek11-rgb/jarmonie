export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`Variable d'environnement manquante : ${name} (voir apps/api/.env.example)`);
    process.exit(1);
  }
  return v;
}
