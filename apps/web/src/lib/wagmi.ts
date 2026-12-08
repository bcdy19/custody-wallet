import { createConfig, http } from "wagmi";
import { injected, mock } from "wagmi/connectors";
import { defineChain, type Address } from "viem";
import { mnemonicToAccount } from "viem/accounts";

export const chainId = Number(process.env.NEXT_PUBLIC_CHAIN_ID ?? "31337");
export const isAnvil = chainId === 31337;

// RPC goes through the console server (/rpc), like the API does through /api.
const chain = defineChain({
  id: chainId,
  name: isAnvil ? "Anvil" : `chain ${chainId}`,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["/rpc"] } },
});

// Anvil accounts 1-3 of the well-known development mnemonic own the local treasury Safe. The node
// holds their keys, so the mock connector signs by passing eth_signTypedData_v4 to it.
export const devOwners: Address[] = isAnvil
  ? [1, 2, 3].map(
      (i) =>
        mnemonicToAccount("test test test test test test test test test test test junk", {
          addressIndex: i,
        }).address,
    )
  : [];

export const config = createConfig({
  chains: [chain],
  connectors: [injected(), ...(isAnvil ? [mock({ accounts: devOwners as [Address, ...Address[]] })] : [])],
  transports: { [chain.id]: http() },
  ssr: true,
});
