import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdirSync } from 'node:fs'
import { validarConfigFirebaseAndroid } from './firebase-config.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const configPath = resolve(root, 'android/app/google-services.json')
const required = process.argv.includes('--required')
const encoded = process.env.FIREBASE_ANDROID_CONFIG_BASE64

let raw
if (encoded) {
  raw = Buffer.from(encoded, 'base64').toString('utf8')
  validarConfigFirebaseAndroid(raw)
  mkdirSync(dirname(configPath), { recursive: true })
  writeFileSync(configPath, raw, { encoding: 'utf8', mode: 0o600 })
} else if (existsSync(configPath)) {
  raw = readFileSync(configPath, 'utf8')
  validarConfigFirebaseAndroid(raw)
}

if (required && !raw) {
  throw new Error('Configure FIREBASE_ANDROID_CONFIG_BASE64 nos segredos do GitHub Actions ou adicione o arquivo local ignorado android/app/google-services.json.')
}

const enabled = Boolean(raw)
if (process.env.GITHUB_ENV) {
  appendFileSync(process.env.GITHUB_ENV, `VITE_FCM_ANDROID_ENABLED=${enabled}\n`)
}
console.log(`FCM Android ${enabled ? 'habilitado' : 'desabilitado'} para este build.`)
