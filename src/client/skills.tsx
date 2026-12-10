/** Skills page: list installed skills (enabled and disabled), toggle invocation, edit, import and export. */
import { useEffect, useState } from 'react'
import type { SkillView, SkillsView } from './api.ts'
import { usePoll } from './api.ts'
import { Button, Icon, InfoTip, Modal, Switch } from './controls.tsx'
import { useAction, usePanel } from './provider.tsx'
import { Hint, LabelValue, LoadState, PageHead, Section, When } from './widgets.tsx'

/** Trigger a browser download of the exported SKILL.md text. */
function download(name: string, body: string) {
  const url = URL.createObjectURL(new Blob([body], { type: 'text/markdown' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${name}-SKILL.md`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

function SkillRow({ skill, onEdit }: { skill: SkillView; onEdit: (skill: SkillView) => void }) {
  const { t, call } = usePanel()
  const toggle = useAction((model: boolean, user: boolean) => call('PUT skills/:name/invocation',
    { name: skill.name, body: { model_invocable: model, user_invocable: user } }))
  const remove = useAction(() => call('DELETE skills/:name', { name: skill.name }))
  const exported = useAction(async () => {
    const view = await call('GET skills/:name/export', { name: skill.name }) as { name: string; body: string }
    download(view.name, view.body)
  })
  return <li className="dt-card">
    <div className="dt-card-head">
      <div className="dt-row-main">
        <div className="dt-row-title">
          <span className="dt-card-title">{skill.name}</span>
          {skill.description && <InfoTip text={skill.description} />}
        </div>
      </div>
      <div className="dt-row-actions">
        <Switch checked={skill.model_invocable} onChange={model => void toggle.run(model, skill.user_invocable)}
          label={t('skillsModelInvoke')} />
        <Switch checked={skill.user_invocable} onChange={user => void toggle.run(skill.model_invocable, user)}
          label={t('skillsUserInvoke')} />
      </div>
    </div>
    {skill.preview && <p className="dt-hint dt-clamp">{skill.preview}</p>}
    <div className="dt-row-meta">
      <LabelValue label={t('skillsUpdated')} value={skill.updated_at ? <When at={skill.updated_at} /> : t('empty')} />
    </div>
    <div className="dt-row-buttons">
      <Button icon={<Icon name="plus" />} onClick={() => onEdit(skill)}>{t('skillsEdit')}</Button>
      <Button icon={<Icon name="copy" />} onClick={() => void exported.run()}>{t('skillsExport')}</Button>
      <Button variant="outline" icon={<Icon name="trash" />} onClick={() => void remove.run()}>{t('skillsDelete')}</Button>
    </div>
  </li>
}

function SkillEditModal({ skill, onClose, onSaved }: { skill: SkillView | null; onClose: () => void; onSaved: () => void }) {
  const { t, call } = usePanel()
  const [name, setName] = useState(skill?.name ?? '')
  const [description, setDescription] = useState(skill?.description ?? '')
  const [body, setBody] = useState('')
  const [loaded, setLoaded] = useState(false)
  const save = useAction((nextName: string, nextDescription: string, nextBody: string) => call('PUT skills/:name',
    { name: nextName, body: { name: nextName, description: nextDescription, body: nextBody } }))
  // Load the current SKILL.md body once when the modal opens; switching rows must not reset the draft.
  useEffect(() => {
    if (!skill) return
    let active = true
    setName(skill.name)
    setDescription(skill.description)
    void call('GET skills/:name', { name: skill.name }).then(view => {
      if (!active) return
      setBody((view as { body: string }).body)
      setLoaded(true)
    }).catch(() => { if (active) setLoaded(true) })
    return () => { active = false }
  }, [skill, call])
  return <Modal open={!!skill} onClose={onClose} title={t('skillsEditTitle')} closeLabel={t('close')} description={t('skillsEditHint')}
    footer={<>
      <Button onClick={onClose}>{t('close')}</Button>
      <Button variant="primary" disabled={save.busy || !name.trim()}
        onClick={() => void save.run(name.trim(), description.trim(), body.trim()).then(ok => { if (ok) onSaved() })}>
        {t('skillsSave')}
      </Button>
    </>}>
    {skill && !loaded && <p className="dt-hint">{t('loading')}</p>}
    <div className="dt-form">
      <label className="dt-field">
        <span className="dt-subhead dt-section-title">{t('skillsName')}</span>
        <input className="dt-input" value={name} onChange={event => setName(event.target.value)} />
      </label>
      <label className="dt-field">
        <span className="dt-subhead dt-section-title">{t('skillsDescription')}</span>
        <input className="dt-input" value={description} onChange={event => setDescription(event.target.value)} />
      </label>
      <label className="dt-field">
        <span className="dt-subhead dt-section-title">{t('skillsBody')}</span>
        <textarea className="dt-textarea" rows={12} value={body} onChange={event => setBody(event.target.value)} />
      </label>
    </div>
  </Modal>
}

export function SkillsPage() {
  const { t, call, notify } = usePanel()
  const { data, error } = usePoll<SkillsView>(() => call('GET skills'), [])
  const importAction = useAction((name: string | undefined, body: string) =>
    call('POST skills/import', { body: { name, body: importBody } }))
  const [editing, setEditing] = useState<SkillView | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [importName, setImportName] = useState('')
  const [importBody, setImportBody] = useState('')
  const skills = data?.skills ?? []
  const enabled = skills.filter(skill => skill.model_invocable)
  const disabled = skills.filter(skill => !skill.model_invocable)
  return <div className="dt-form">
    <PageHead title={t('skillsTitle')}>
      <span className="dt-hint">{t('skillsIntro')}</span>
    </PageHead>
    <LoadState error={error} loading={!data} />
    {data &&
      <>
        {skills.length === 0 && <Hint>{t('skillsEmpty')}</Hint>}
        {enabled.length > 0 && <Section title={t('skillsEnabled')} count={enabled.length}>
          <ul className="dt-list">{enabled.map(skill => <SkillRow key={skill.name} skill={skill} onEdit={setEditing} />)}</ul>
        </Section>}
        {disabled.length > 0 && <Section title={t('skillsDisabled')} count={disabled.length}>
          <ul className="dt-list">{disabled.map(skill => <SkillRow key={skill.name} skill={skill} onEdit={setEditing} />)}</ul>
        </Section>}
        <Section title={t('skillsRoot')} action={<Button icon={<Icon name="plus" />}
          onClick={() => setImportOpen(!importOpen)}>{t('skillsImport')}</Button>}>
          {importOpen && <div className="dt-card">
            <div className="dt-card-head">
              <div className="dt-row-title"><span className="dt-card-title">{t('skillsImportTitle')}</span></div>
            </div>
            <div className="dt-form">
              <label className="dt-field">
                <span className="dt-subhead dt-section-title">{t('skillsImportName')}</span>
                <input className="dt-input" value={importName} onChange={event => setImportName(event.target.value)} />
              </label>
              <label className="dt-field">
                <span className="dt-subhead dt-section-title">{t('skillsBody')}</span>
                <textarea className="dt-textarea" rows={10} value={importBody}
                  onChange={event => setImportBody(event.target.value)} />
              </label>
            </div>
            <div className="dt-row-buttons">
              <Button variant="primary" disabled={importAction.busy || !importBody.trim()}
                onClick={() => void importAction.run(importName.trim() || undefined, importBody.trim()).then(ok => {
                  if (ok) { notify(t('skillsImported')); setImportOpen(false); setImportName(''); setImportBody('') }
                })}>{t('skillsImport')}</Button>
            </div>
          </div>}
        </Section>
      </>}
    <SkillEditModal skill={editing} onClose={() => setEditing(null)}
      onSaved={() => { setEditing(null); notify(t('skillsSaved')) }} />
  </div>
}
