// The CLI supplies only validated user restrictions. There is no permission grant here.
interface Ceilings {
  maxParallel: number;
  maxAttempts: number;
  maxWallMs: number;
  deny: string[];
  profile: string;
}
let current: (() => Ceilings | null) | undefined;
export function bindProfile(resolve: () => Ceilings | null) {
  if (current) throw Error("Profile already bound");
  current = resolve;
}
export function restrict<T extends Omit<Ceilings, "profile">>(p: T) {
  if (!current) return p;
  const user = current();
  if (!user) return p;
  return {
    ...p,
    profile: user.profile,
    deny: [...new Set([...p.deny, ...user.deny])],
    maxParallel: Math.min(user.maxParallel, p.maxParallel),
    maxAttempts: Math.min(user.maxAttempts, p.maxAttempts),
    maxWallMs: Math.min(user.maxWallMs, p.maxWallMs),
  };
}
