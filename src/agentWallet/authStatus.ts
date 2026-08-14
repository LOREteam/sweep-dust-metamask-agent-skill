export function isAuthenticatedAgentWalletStatus(fields: Record<string, string>): boolean {
  return fields["authenticated"] === "true" ||
    fields["status"]?.toUpperCase() === "AUTHENTICATED";
}
