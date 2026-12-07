// The slice of omo's engine (senpi) that extension.ts imports at runtime from inside omo, which provides the module;
// herdr-omo doesn't depend on it.
declare module '@code-yeongyu/senpi' {
  export function getPackageDir(): string

  export class SessionManager {
    static list(
      cwd: string,
      sessionDir?: string,
    ): Promise<{ path: string; name?: string; firstMessage: string; modified: Date; messageCount: number }[]>
  }

  export class SettingsManager {
    static create(cwd: string, agentDir?: string): SettingsManager
    getTheme(): string | undefined
  }

  export class DefaultResourceLoader {
    constructor(options: {
      cwd: string
      agentDir: string
      settingsManager: SettingsManager
      noExtensions?: boolean
      noSkills?: boolean
      noPromptTemplates?: boolean
      noContextFiles?: boolean
    })
    reload(): Promise<void>
    getThemes(): { themes: { name?: string; sourcePath?: string }[] }
  }
}
