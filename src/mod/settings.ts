// The settings panel: sign-in and accounts, and project trust. It stays out of the transcript and opens from the
// footer or from /login, /logout and /trust, which omo's RPC refuses as interactive commands.
import { h_flex, Input, InputState, v_flex } from 'gpui-base'
import { div } from 'gpui-kit'
import type { Context, Element } from 'gpui-kit'

import { button, optionCard, sized } from './main'
import type { Theme } from './main'
import type { AuthCommand, AuthEvent, AuthProvider, Event, ProjectTrust, ProviderAccount } from './rpc'

export type Page = 'sign-in' | 'trust'

const PAGES: [Page, string][] = [
  ['sign-in', 'Sign-in'],
  ['trust', 'Trust'],
]

type Login = { provider: string; url?: string; code?: string; progress?: string }

export class SettingsPanel {
  page: Page | null = null
  providers: AuthProvider[] = []
  storeNote: string | null = null
  // The provider whose accounts are listed, and the account a Remove click is waiting to have confirmed.
  accountsOf: string | null = null
  accounts: ProviderAccount[] = []
  confirming: string | null = null
  login: Login | null = null
  // Prompts a provider asked during this tab's sign-in. omo drops them when the sign-in ends without saying so.
  loginAsks = new Set<string>()
  keyFor: string | null = null
  keyInput: InputState | null = null
  trust: ProjectTrust | null = null
  notice: string | null = null
  error: string | null = null

  constructor(private send: (command: AuthCommand) => void) {}

  // InputState needs a live host, so the tab makes it in its own init.
  init() {
    this.keyInput = InputState.new({ placeholder: 'Paste the API key and press Enter' })
    this.keyInput.set_masked(true)
    this.keyInput.on('submit', (_e, cx) => this.submitKey(cx))
  }

  show(page: Page) {
    this.close()
    this.page = page
    this.notice = null
    this.error = null
    if (page === 'sign-in') this.send({ type: 'get_auth_providers', id: 'auth-providers' })
    else this.send({ type: 'get_project_trust', id: 'project-trust' })
  }

  close() {
    this.page = null
    this.keyFor = null
    this.accountsOf = null
    this.confirming = null
  }

  handle(msg: Event): boolean {
    if (msg.type === 'extension_ui_request' && this.login && !msg.toolCallId) this.loginAsks.add(msg.id)
    if (!isAuthEvent(msg)) return false
    switch (msg.type) {
      case 'auth_login_url':
        this.login = { ...this.loginFor(msg.provider), url: msg.url }
        break
      case 'device_code':
        this.login = { ...this.loginFor(msg.provider), code: msg.userCode }
        break
      case 'auth_login_progress':
        this.login = { ...this.loginFor(msg.provider), progress: msg.text }
        break
      case 'auth_login_end': {
        this.login = null
        const name = this.providerName(msg.provider)
        if (msg.success) this.done(`Signed in to ${name}.${replacedNote(msg.replaced)}`)
        else this.error = msg.error ?? `Signing in to ${name} failed.`
        this.refreshProviders()
        break
      }
      case 'auth_accounts_changed':
        if (msg.provider === this.accountsOf) this.refreshAccounts()
        break
      case 'response':
        this.respond(msg)
        break
    }
    return true
  }

  respond(msg: Extract<AuthEvent, { type: 'response' }>) {
    if (!msg.success) {
      this.error = msg.error ?? `${msg.command} failed`
      // A sign-in that changed since the list was read: show the list as it is now.
      if (msg.errorCode === 'stale_login') this.refreshProviders()
      return
    }
    switch (msg.command) {
      case 'get_auth_providers':
        this.providers = msg.data.providers
        this.storeNote = msg.data.storeError
          ? `omo couldn't read its sign-in store: ${msg.data.storeError.reason}`
          : msg.data.storeBusy
            ? 'The sign-in store is busy in another omo; this list may be behind.'
            : null
        break
      case 'get_provider_accounts':
        this.accounts = msg.data.accounts
        break
      case 'get_project_trust':
        this.trust = msg.data
        break
      case 'set_project_trust':
        this.trust = msg.data
        this.done('Trust saved. Project resources load or unload now.')
        break
      case 'login_api_key':
        this.done(`Key saved.${replacedNote(msg.data?.replaced)}`)
        this.refreshProviders()
        break
      case 'logout': {
        const unconfirmed =
          msg.data?.status === 'remote_revocation_unconfirmed'
            ? ' Remote revocation not confirmed; disconnect the app in ChatGPT Settings.'
            : ''
        this.done(['Signed out.' + unconfirmed, ...(msg.data?.notices ?? [])].join(' '))
        this.refreshProviders()
        break
      }
      case 'account_remove': {
        const next = msg.data?.next
        const serves =
          next === undefined ? '' : next ? ` Next turn uses ${next.name}.` : ' No account is left to serve.'
        this.done(`Account removed.${serves}${msg.data?.notice ? ` ${msg.data.notice}` : ''}`)
        this.refreshAccounts()
        break
      }
      case 'account_pin':
        this.refreshAccounts()
        break
    }
  }

  signIn(provider: AuthProvider, cx: Context) {
    this.notice = null
    this.error = null
    if (provider.authType === 'api_key') {
      this.keyFor = provider.id
      this.keyInput?.set_value('')
      this.keyInput?.focus()
    } else {
      this.login = { provider: provider.id }
      this.loginAsks.clear()
      this.send({ type: 'login_start', provider: provider.id })
    }
    cx.notify()
  }

  submitKey(cx: Context) {
    const key = this.keyInput?.value().trim()
    if (!key || !this.keyFor) return
    this.send({ type: 'login_api_key', provider: this.keyFor, key })
    this.keyInput?.set_value('')
    this.keyFor = null
    cx.notify()
  }

  // expectedLoginId signs out only the sign-in this list showed, never one made since.
  signOut(provider: AuthProvider) {
    this.send({
      type: 'logout',
      provider: provider.id,
      ...(provider.loginId ? { expectedLoginId: provider.loginId } : {}),
    })
  }

  showAccounts(provider: string | null) {
    this.accountsOf = provider
    this.accounts = []
    this.confirming = null
    if (provider) this.refreshAccounts()
  }

  pin(account: ProviderAccount) {
    this.send({ type: 'account_pin', provider: this.accountsOf!, name: account.pinned ? null : account.name })
  }

  remove(account: ProviderAccount) {
    if (this.confirming !== account.name) {
      this.confirming = account.name
      return
    }
    this.confirming = null
    this.send({ type: 'account_remove', provider: this.accountsOf!, name: account.name })
  }

  setTrust(choice: string) {
    if (this.trust) this.send({ type: 'set_project_trust', choice, expectedCwd: this.trust.cwd })
  }

  refreshProviders() {
    if (this.page === 'sign-in') this.send({ type: 'get_auth_providers', id: 'auth-providers' })
  }

  refreshAccounts() {
    if (this.accountsOf)
      this.send({ type: 'get_provider_accounts', id: 'provider-accounts', provider: this.accountsOf })
  }

  done(notice: string) {
    this.notice = notice
    this.error = null
  }

  loginFor(provider: string): Login {
    return this.login?.provider === provider ? this.login : { provider }
  }

  providerName(id: string): string {
    return this.providers.find((p) => p.id === id)?.name ?? id
  }

  render(t: Theme): Element {
    const page = this.page!
    const body = page === 'sign-in' ? (this.accountsOf ? this.accountsPage(t) : this.signInPage(t)) : this.trustPage(t)
    return v_flex()
      .id('omo-settings')
      .max_h(360)
      .rounded(12)
      .bg(t.surface)
      .border(1)
      .border_color(t.border)
      .overflow_hidden()
      .child(
        h_flex()
          .px(12)
          .py(8)
          .gap(4)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .children(PAGES.map(([id, label]) => tab(t, id, label, id === page, (cx) => this.go(id, cx))))
          .child(div().flex_1())
          .child(button(t, 'omo-settings-close', 'Close', 'small', (_e, cx) => this.closeAndNotify(cx))),
      )
      .when(Boolean(this.notice || this.error || this.storeNote), (el) =>
        el.child(
          div()
            .px(16)
            .pt(10)
            .text_size(sized(12))
            .text_color(this.error ? t.error : t.muted)
            .child(this.error ?? this.notice ?? this.storeNote ?? ''),
        ),
      )
      .child(v_flex().id('omo-settings-body').flex_1().min_h_0().overflow_y_scroll().px(16).py(10).gap(8).child(body))
  }

  go(page: Page, cx: Context) {
    this.show(page)
    cx.notify()
  }

  closeAndNotify(cx: Context) {
    this.close()
    cx.notify()
  }

  signInPage(t: Theme): Element {
    const login = this.login
    const signedIn = this.providers.filter((p) => p.status.configured)
    const others = this.providers.filter((p) => !p.status.configured)
    return v_flex()
      .gap(8)
      .when(Boolean(login), (el) => el.child(this.loginBox(t, login!)))
      .when(Boolean(this.keyFor), (el) =>
        el.child(
          v_flex()
            .gap(6)
            .child(
              div()
                .font_medium()
                .child(`API key for ${this.providerName(this.keyFor!)}`),
            )
            .child(
              h_flex()
                .gap(8)
                .items_center()
                .child(div().flex_1().min_w_0().child(Input.new(this.keyInput!)))
                .child(button(t, 'omo-key-save', 'Save', 'primary', (_e, cx) => this.submitKey(cx)))
                .child(
                  button(t, 'omo-key-cancel', 'Cancel', 'plain', (_e, cx) => {
                    this.keyFor = null
                    cx.notify()
                  }),
                ),
            ),
        ),
      )
      .child(heading(t, 'SIGNED IN'))
      .children(
        signedIn.length
          ? signedIn.map((p) => this.providerRow(t, p))
          : [
              div()
                .text_color(t.dim)
                .text_size(sized(12))
                .child(this.providers.length ? 'None yet.' : 'Loading…'),
            ],
      )
      .when(others.length > 0, (el) =>
        el.child(heading(t, 'SIGN IN TO')).children(others.map((p) => this.providerRow(t, p))),
      )
  }

  loginBox(t: Theme, login: Login): Element {
    return v_flex()
      .gap(6)
      .px(12)
      .py(10)
      .rounded(10)
      .bg(t.raised)
      .border(1)
      .border_color(t.accent)
      .child(
        div()
          .font_medium()
          .child(`Signing in to ${this.providerName(login.provider)}…`),
      )
      .when(Boolean(login.code), (el) =>
        el.child(
          h_flex()
            .gap(8)
            .child(div().text_color(t.muted).child('Code'))
            .child(div().font_semibold().child(login.code!)),
        ),
      )
      .when(Boolean(login.url), (el) =>
        el.child(div().text_size(sized(12)).text_color(t.md_link).truncate().child(login.url!)),
      )
      .when(Boolean(login.progress), (el) =>
        el.child(div().text_size(sized(12)).text_color(t.dim).truncate().child(login.progress!)),
      )
      .child(
        h_flex()
          .gap(8)
          .when(Boolean(login.url), (el) =>
            el
              .child(button(t, 'omo-login-open', 'Open sign-in page', 'primary', (_e, cx) => cx.open_url(login.url!)))
              .child(button(t, 'omo-login-copy', 'Copy link', 'plain', (_e, cx) => cx.write_to_clipboard(login.url!))),
          )
          .child(
            button(t, 'omo-login-cancel', 'Cancel', 'plain', (_e, cx) => {
              this.send({ type: 'login_cancel', provider: login.provider })
              cx.notify()
            }),
          ),
      )
  }

  providerRow(t: Theme, p: AuthProvider): Element {
    const s = p.status
    const detail = !s.configured
      ? p.authType === 'api_key'
        ? 'API key'
        : 'Browser sign-in'
      : [s.label ?? s.source, p.keyHint ? `key …${p.keyHint}` : ''].filter(Boolean).join(' · ')
    // A provider that takes both a browser sign-in and an API key is listed once for each.
    const id = `omo-provider-${p.id}-${p.authType}`
    return (
      h_flex()
        .id(id)
        .gap(10)
        .px(12)
        .py(6)
        .rounded(8)
        .items_center()
        .min_w_0()
        .bg(t.raised)
        .child(div().flex_none().font_medium().child(p.name))
        .child(div().flex_1().min_w_0().truncate().text_size(sized(12)).text_color(t.muted).child(detail))
        .when(s.configured, (el) =>
          el.child(
            button(t, `${id}-accounts`, 'Accounts', 'small', (_e, cx) => {
              this.showAccounts(p.id)
              cx.notify()
            }),
          ),
        )
        // Only a sign-in omo stored can be signed out here; environment keys and models.json stay as they are.
        .when(s.configured && s.source === 'stored', (el) =>
          el.child(
            button(t, `${id}-logout`, 'Log out', 'small', (_e, cx) => {
              this.signOut(p)
              cx.notify()
            }),
          ),
        )
        .child(button(t, `${id}-login`, s.configured ? 'Add' : 'Log in', 'small', (_e, cx) => this.signIn(p, cx)))
    )
  }

  accountsPage(t: Theme): Element {
    return v_flex()
      .gap(8)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            button(t, 'omo-accounts-back', '‹ Back', 'small', (_e, cx) => {
              this.showAccounts(null)
              cx.notify()
            }),
          )
          .child(
            div()
              .font_medium()
              .child(`${this.providerName(this.accountsOf!)} accounts`),
          ),
      )
      .children(
        this.accounts.length
          ? this.accounts.map((a, i) => this.accountRow(t, a, i))
          : [div().text_color(t.dim).text_size(sized(12)).child('No saved accounts.')],
      )
  }

  accountRow(t: Theme, a: ProviderAccount, i: number): Element {
    const id = `omo-account-${i}`
    const label = a.displayName ? `${a.displayName} (${a.name})` : a.name
    const flags = [
      a.active && 'active',
      a.pinned && 'pinned',
      a.blocked && `blocked${a.blockedReason ? `: ${a.blockedReason.replace('_', ' ')}` : ''}`,
      a.paused && 'paused (usage limit)',
      a.signedOut && 'signed out',
      a.source === 'env' && 'environment',
      a.email,
    ].filter(Boolean)
    return (
      h_flex()
        .id(id)
        .gap(10)
        .px(12)
        .py(6)
        .rounded(8)
        .items_center()
        .min_w_0()
        .bg(a.pinned ? t.selected : t.raised)
        .child(div().flex_none().font_medium().child(label))
        .child(div().flex_1().min_w_0().truncate().text_size(sized(12)).text_color(t.muted).child(flags.join(' · ')))
        .child(
          button(t, `${id}-pin`, a.pinned ? 'Unpin' : 'Pin', 'small', (_e, cx) => {
            this.pin(a)
            cx.notify()
          }),
        )
        // Environment accounts come from the environment, and omo refuses to remove them.
        .when(a.source !== 'env', (el) =>
          el.child(
            button(t, `${id}-remove`, this.confirming === a.name ? 'Confirm remove' : 'Remove', 'small', (_e, cx) => {
              this.remove(a)
              cx.notify()
            }),
          ),
        )
    )
  }

  trustPage(t: Theme): Element {
    const trust = this.trust
    if (!trust) return div().text_color(t.dim).child('Loading…')
    const state = !trust.requiresTrust
      ? 'Nothing in this folder needs trust.'
      : trust.projectTrusted
        ? 'Trusted: project settings, skills, extensions and MCP servers load.'
        : 'Not trusted: project settings, skills, extensions and MCP servers stay off.'
    const saved = trust.saved
      ? `Saved decision: ${trust.saved.trusted ? 'trust' : 'do not trust'} for ${trust.saved.path}`
      : 'No decision saved.'
    return v_flex()
      .gap(8)
      .child(div().font_medium().child(trust.cwd))
      .child(div().text_color(t.muted).text_size(sized(12)).child(state))
      .child(div().text_color(t.dim).text_size(sized(12)).child(saved))
      .children(
        trust.locked
          ? [
              div()
                .text_color(t.dim)
                .text_size(sized(12))
                .child('Set by how omo was launched; it can’t be changed here.'),
            ]
          : trust.choices.map((c, i) =>
              optionCard(t, `omo-trust-${i}`, i, c.label, undefined, false, false).on_click((_e, cx) => {
                this.setTrust(c.choice)
                cx.notify()
              }),
            ),
      )
  }
}

function isAuthEvent(msg: Event): msg is AuthEvent {
  return msg.type === 'response' ? PANEL_COMMANDS.has(msg.command) : AUTH_EVENTS.has(msg.type)
}

const AUTH_EVENTS = new Set<string>([
  'auth_login_url',
  'device_code',
  'auth_login_progress',
  'auth_login_end',
  'auth_accounts_changed',
])
const PANEL_COMMANDS = new Set<string>([
  'get_auth_providers',
  'get_provider_accounts',
  'get_project_trust',
  'set_project_trust',
  'login_start',
  'login_cancel',
  'login_api_key',
  'logout',
  'account_pin',
  'account_remove',
])

function replacedNote(replaced: 'api_key' | 'oauth' | undefined): string {
  if (!replaced) return ''
  return ` It replaced the stored ${replaced === 'oauth' ? 'browser sign-in' : 'API key'}; auth.json was backed up first.`
}

function heading(t: Theme, text: string) {
  return div().pt(4).text_size(sized(11)).font_semibold().text_color(t.dim).child(text)
}

function tab(t: Theme, id: Page, label: string, active: boolean, onClick: (cx: Context) => void) {
  return div()
    .id(`omo-settings-${id}`)
    .px(10)
    .py(3)
    .rounded(6)
    .text_size(sized(12))
    .font_medium()
    .cursor_pointer()
    .text_color(active ? t.foreground : t.muted)
    .when(active, (el) => el.bg(t.selected))
    .hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => onClick(cx))
    .child(label)
}
