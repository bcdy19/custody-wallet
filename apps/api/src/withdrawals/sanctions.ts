// Ethereum-format addresses in the OFAC SDN list as published in sdn.csv, where each appears in the
// remarks as "Digital Currency Address - <ticker> 0x...". The same address format is used on every EVM
// chain, so all of them are kept whatever the ticker.
export function sdnEvmAddresses(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(
    /Digital Currency Address - [A-Z0-9]+ (0x[0-9a-fA-F]{40})\b/g,
  ))
    out.add(m[1].toLowerCase());
  return [...out];
}
