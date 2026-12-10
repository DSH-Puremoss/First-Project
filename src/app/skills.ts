/** Skills management: read, enable/disable, edit, import and export the user skill directory. */
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { RouteError } from './http.ts'

/** Skill root as the skill-filesystem provider resolves it: $DSH_HOME or ~/.dsh, then `skills`. */
export const SKILLS_ROOT = join(process.env.DSH_HOME ?? homedir(), '.dsh', 'skills')

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const SkillName = z.string().regex(NAME_RE, 'A skill name must be kebab-case (lowercase letters, digits and single hyphens)')

export interface SkillView {
  name: string
  description: string
  /** Model-facing toggle: false means the skill is disabled for automatic invocation. */
  model_invocable: boolean
  /** User-facing toggle (/name references in the conversation window). */
  user_invocable: boolean
  path: string
  directory: string
  /** First lines of the skill body, for a quick preview. */
  preview: string
  updated_at: string
}
export interface SkillsView { skills: SkillView[]; root: string }

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/
/** Frontmatter keys the panel owns; every other key is preserved verbatim on save. */
const OWNED_KEYS = new Set(['name', 'description', 'disable-model-invocation', 'user-invocable'])

const InvocationToggleRequest = z.object({
  model_invocable: z.boolean().optional(),
  user_invocable: z.boolean().optional(),
})
const ImportRequest = z.object({ destination: z.string().optional(), name: z.string().optional(), body: z.string().min(1) })
const SaveRequest = z.object({ name: z.string().regex(NAME_RE, 'A skill name must be kebab-case'), description: z.string().min(1).max(400).optional(), body: z.string().min(1).optional() })

/** Minimal YAML subset parser for the flat `key: value` frontmatter skills use. */
function parseSimple(text: string): Record<string, unknown> {
  const data: Record<string, unknown> = {}
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue
    const at = line.indexOf(':')
    if (at < 0) continue
    const key = line.slice(0, at).trim()
    let value: string | boolean = line.slice(at + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"') && value.length >= 2) || (value.startsWith("'") && value.endsWith("'") && value.length >= 2)) {
      value = value.slice(1, -1)
    } else if (value === 'true') value = true
    else if (value === 'false') value = false
    data[key] = value
  }
  return data
}

/** Read one skill directory's SKILL.md and project the fields the panel shows. */
async function readSkill(directory: string): Promise<SkillView | undefined> {
  const path = join(directory, 'SKILL.md')
  let raw: string
  try { raw = await readFile(path, 'utf8') } catch { return undefined }
  const match = FRONTMATTER_RE.exec(raw)
  const body = match ? match[2]! : raw
  const data = match ? parseSimple(match[1]!) : {}
  const name = typeof data.name === 'string' && data.name ? data.name : basenameOf(directory)
  const description = typeof data.description === 'string' ? data.description : ''
  const stat = await lstat(path).catch(() => undefined)
  return {
    name,
    description,
    model_invocable: data['disable-model-invocation'] !== true,
    user_invocable: data['user-invocable'] !== false,
    path,
    directory,
    preview: body.trim().split('\n').filter(line => line.trim() && !line.startsWith('#')).slice(0, 2).join(' ').slice(0, 160),
    updated_at: stat ? stat.mtime.toISOString() : '',
  }
}

function basenameOf(directory: string): string {
  const parts = directory.split('/')
  return parts[parts.length - 1] ?? ''
}

/** Resolve a `:name` path parameter to a skill directory inside SKILLS_ROOT. */
function skillDirectory(name: string): string {
  const parsed = SkillName.safeParse(name)
  if (!parsed.success) throw new RouteError(400, 'Invalid skill name')
  const directory = join(SKILLS_ROOT, name)
  if (directory !== SKILLS_ROOT && !directory.startsWith(SKILLS_ROOT + '/')) {
    throw new RouteError(400, 'Invalid skill name')
  }
  return directory
}

/** Rewrite the frontmatter of one skill file, preserving every key the panel does not own. */
async function writeFrontmatter(path: string, name: string, description: string,
  modelInvocable: boolean, userInvocable: boolean): Promise<void> {
  const raw = await readFile(path, 'utf8')
  const match = FRONTMATTER_RE.exec(raw)
  const body = match ? match[2]! : raw
  const previous = match ? parseSimple(match[1]!) : {}
  const lines: string[] = ['---']
  lines.push(`name: ${name}`)
  lines.push(`description: ${description.replace(/\n/g, ' ')}`)
  for (const key of Object.keys(previous)) {
    if (OWNED_KEYS.has(key)) continue
    const value = previous[key]
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    lines.push(`${key}: ${text}`)
  }
  lines.push(`disable-model-invocation: ${!modelInvocable}`)
  lines.push(`user-invocable: ${userInvocable}`)
  lines.push('---')
  await writeFile(path, lines.join('\n') + '\n\n' + body.trimStart(), 'utf8')
}

interface RouteInput { params: Record<string, string>; query: Record<string, string>; body: (maxBytes?: number) => Promise<unknown> }
type Route = (input: RouteInput) => unknown | Promise<unknown>

export function skillRoutes(): Record<string, Route> {
  return {
    async 'GET skills'(): Promise<SkillsView> {
      const entries = await readdir(SKILLS_ROOT, { withFileTypes: true }).catch(() => [])
      const skills: SkillView[] = []
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        const skill = await readSkill(join(SKILLS_ROOT, entry.name))
        if (skill) skills.push(skill)
      }
      return { skills, root: SKILLS_ROOT }
    },
    'GET skills/:name': async ({ params }: RouteInput) => {
      const skill = await readSkill(skillDirectory(params.name!))
      if (!skill) throw new RouteError(404, 'Skill not found')
      return { skill, body: await readFile(skill.path, 'utf8') }
    },
    'PUT skills/:name/invocation': async ({ params, body }: RouteInput) => {
      const request = InvocationToggleRequest.parse(await body())
      const skill = await readSkill(skillDirectory(params.name!))
      if (!skill) throw new RouteError(404, 'Skill not found')
      const modelInvocable = request.model_invocable ?? skill.model_invocable
      const userInvocable = request.user_invocable ?? skill.user_invocable
      await writeFrontmatter(skill.path, skill.name, skill.description, modelInvocable, userInvocable)
      return readSkill(skill.directory)
    },
    'PUT skills/:name': async ({ params, body }: RouteInput) => {
      const request = SaveRequest.parse(await body())
      const directory = skillDirectory(params.name!)
      const skill = await readSkill(directory)
      if (!skill) throw new RouteError(404, 'Skill not found')
      const target = skillDirectory(request.name)
      if (skill.name !== request.name) {
        if (await lstat(target).then(() => true, () => false)) {
          throw new RouteError(400, 'A skill with that name already exists')
        }
        await mkdir(join(target, '..'), { recursive: true })
        await rename(directory, target)
        await writeFrontmatter(join(target, 'SKILL.md'), request.name, request.description ?? skill.description,
          skill.model_invocable, skill.user_invocable)
        const saved = await readSkill(target)
        if (!saved) throw new RouteError(500, 'Skill write failed')
        return saved
      }
      await writeFrontmatter(skill.path, request.name, request.description ?? skill.description,
        skill.model_invocable, skill.user_invocable)
      const saved = await readSkill(directory)
      return saved ?? skill
    },
    'POST skills/import': async ({ body }: RouteInput) => {
      const request = ImportRequest.parse(await body(512 * 1024))
      const raw = request.body
      const match = FRONTMATTER_RE.exec(raw)
      const data = match ? parseSimple(match[1]!) : {}
      const frontmatterName = typeof data.name === 'string' ? data.name : ''
      const name = SkillName.parse(request.destination ?? request.name ?? frontmatterName)
      const directory = join(SKILLS_ROOT, name)
      if (await lstat(join(directory, 'SKILL.md')).then(() => true, () => false)) {
        throw new RouteError(400, 'A skill with that name already exists')
      }
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'SKILL.md'), raw, 'utf8')
      const skill = await readSkill(directory)
      return skill ?? { name, description: '', model_invocable: true, user_invocable: true, path: join(directory, 'SKILL.md'), directory, preview: '', updated_at: '' }
    },
    'GET skills/:name/export': async ({ params }: RouteInput) => {
      const skill = await readSkill(skillDirectory(params.name!))
      if (!skill) throw new RouteError(404, 'Skill not found')
      return { name: skill.name, body: await readFile(skill.path, 'utf8') }
    },
    'DELETE skills/:name': async ({ params }: RouteInput) => {
      const skill = await readSkill(skillDirectory(params.name!))
      if (!skill) throw new RouteError(404, 'Skill not found')
      await rm(skill.directory, { recursive: true, force: true })
      return { deleted: true, name: params.name }
    },
  }
}
