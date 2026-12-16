const bearer = /^Bearer ([A-Za-z0-9._-]+)$/i;
const emailAddress = /^[^\s@]+@[^\s@]+$/;
const normalize = email => email.trim().toLowerCase();

/**
 * Pass an OAuth2Client from google-auth-library as client.
 * The returned check resolves to the invited identity ({ email, name }) or false.
 */
export function createGoogleAuthorizer({ client, clientId, invitedEmails }) {
  if (typeof client?.verifyIdToken !== 'function' || typeof clientId !== 'string' || !clientId.trim()) {
    throw new TypeError('A Google verifier and OAuth client ID are required');
  }
  const invitations = new Set(invitedEmails.map(normalize).filter(email => emailAddress.test(email)));

  return async request => {
    const authorization = request.headers.authorization;
    if (invitations.size === 0 || typeof authorization !== 'string' || authorization.length > 8192) return false;
    const match = bearer.exec(authorization);
    if (!match) return false;
    try {
      const ticket = await client.verifyIdToken({ idToken: match[1], audience: clientId });
      const payload = ticket.getPayload();
      if (payload?.email_verified !== true || typeof payload.email !== 'string') return false;
      const email = normalize(payload.email);
      const authoritative = email.endsWith('@gmail.com') || (typeof payload.hd === 'string' && payload.hd.trim() !== '');
      if (!authoritative || !invitations.has(email)) return false;
      const name = typeof payload.name === 'string' ? payload.name.trim().slice(0, 80) : '';
      const expiresAt = typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp * 1000 : undefined;
      return { email, name: name || null, ...(expiresAt === undefined ? {} : { expiresAt }) };
    } catch {
      return false;
    }
  };
}
