export function fail(message: string): never {
  console.error(`homo: ${message}`)
  process.exit(1)
}
