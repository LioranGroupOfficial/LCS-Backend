/** Minimal offline double for the ESM jose package during Jest route boot. */
export class EncryptJWT {
  constructor(private readonly payload: Record<string, unknown>) {}
  setProtectedHeader(): this { return this; }
  setIssuedAt(): this { return this; }
  setIssuer(): this { return this; }
  setAudience(): this { return this; }
  setExpirationTime(): this { return this; }
  async encrypt(): Promise<string> { return Buffer.from(JSON.stringify(this.payload)).toString('base64url'); }
}

export async function jwtDecrypt<T = Record<string, unknown>>(): Promise<{ payload: T }> {
  throw new Error('Synthetic jose verifier disabled in Jest.');
}
