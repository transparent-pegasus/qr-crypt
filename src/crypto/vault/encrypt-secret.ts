// Vault seed encryption uses AES-256-GCM with a 12B CSPRNG IV.
// AAD must come from buildVaultAadV3; a purpose label alone is prohibited.
// After encryption, the caller is responsible for zeroizing the plaintext seed.
import type { EncryptedSecret, VaultSecretRole } from "@/schemas/domain"
import type { VaultAadFieldsV3 } from "@/crypto/pq/wire-bytes"
import { buildVaultAadV3, keyIdRawBytes } from "@/crypto/pq/wire-bytes"
import { AppError } from "@/crypto/errors"
import { randomBytes } from "@/crypto/random"
import { isVaultKey } from "@/crypto/vault/is-vault-key"
import { toOwnedArrayBuffer } from "@/lib/bytes"
import {
  HQC_SEED_BYTES,
  IV_BYTES,
  ML_KEM_SEED_BYTES,
  SLH_DSA_SEED_BYTES,
} from "@/lib/limits"

// Exhaustive over VaultSecretRole: a new role does not typecheck without its length.
export const VAULT_SEED_BYTES: Readonly<Record<VaultSecretRole, number>> = {
  "ml-kem-seed": ML_KEM_SEED_BYTES,
  "hqc-seed": HQC_SEED_BYTES,
  "slh-dsa-seed": SLH_DSA_SEED_BYTES,
}

interface EncryptSecretArgs {
  vaultKey: CryptoKey
  plaintextSecret: Uint8Array
  aad: VaultAadFieldsV3
}

export async function encryptSecret(args: EncryptSecretArgs): Promise<EncryptedSecret> {
  try {
    if (
      !isVaultKey(args.vaultKey) ||
      !(args.plaintextSecret instanceof Uint8Array) ||
      args.plaintextSecret.byteLength !== VAULT_SEED_BYTES[args.aad.role]
    ) {
      throw new AppError("ENCRYPTION_FAILED")
    }
    keyIdRawBytes(args.aad.identityId)
    keyIdRawBytes(args.aad.keyId)
    const iv = randomBytes(IV_BYTES)
    const additionalData = buildVaultAadV3(args.aad)
    const ciphertext = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          name: "AES-GCM",
          iv: toOwnedArrayBuffer(iv),
          additionalData: toOwnedArrayBuffer(additionalData),
          tagLength: 128,
        },
        args.vaultKey,
        toOwnedArrayBuffer(args.plaintextSecret),
      ),
    )
    return { iv, ciphertext }
  } catch {
    throw new AppError("ENCRYPTION_FAILED")
  }
}
