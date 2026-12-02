function identityPart(value) {
  return typeof value === 'string' && /^[a-z\d][a-z\d_.-]{0,127}$/i.test(value) &&
    !['unknown', 'null', 'undefined'].includes(value.toLowerCase()) ? value : null;
}

export function claudeStatusIdentity(account) {
  const email = account?.email;
  const accountId = identityPart(account?.accountUuid ?? account?.accountId ?? account?.account_id);
  const organizationId = identityPart(account?.organizationUuid ?? account?.organizationId ?? account?.organization_id);
  return {
    accountId, organizationId,
    email: typeof email === 'string' && /^[^\s*@]+@[^\s*@]+\.[^\s*@]+$/.test(email) ? email.toLowerCase() : null,
  };
}

export const expectsClaudeIdentity = profile => Boolean(profile.expectedIdentity || profile.expectedEmail);

export function matchesClaudeIdentity(profile, account) {
  if (account?.loggedIn !== true || account.authMethod !== 'claude.ai' || !expectsClaudeIdentity(profile)) return false;
  const { accountId, organizationId, email } = claudeStatusIdentity(account);
  const identity = organizationId && accountId ? accountId + ':' + organizationId : null;
  const expected = profile.expectedIdentity;
  return (!expected || expected === accountId || expected === identity) &&
    (!profile.expectedEmail || profile.expectedEmail.toLowerCase() === email);
}
