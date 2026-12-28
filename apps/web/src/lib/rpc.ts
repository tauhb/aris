import { createContext, useContext } from 'react'
import { createORPCClient } from '@orpc/client'
import { RPCLink } from '@orpc/client/fetch'
import type { ContractRouterClient } from '@orpc/contract'
import type { Contract } from '@aris/contracts'

export type Rpc = ContractRouterClient<Contract>

export function createRpc(): Rpc {
  return createORPCClient(new RPCLink({ url: `${location.origin}/rpc`, fetch: (req, init) => fetch(req, { ...init, credentials: 'include' }) }))
}
export const RpcContext = createContext<Rpc | null>(null)
export function useRpc(): Rpc {
  const r = useContext(RpcContext)
  if (!r) throw new Error('thiếu RpcContext')
  return r
}
