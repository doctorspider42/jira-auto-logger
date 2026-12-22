import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Modal } from '@/components/common/Modal'
import { openExternal } from '@/utils/external'

interface LicensedPackage {
  name: string
  version: string
  /** SPDX expression, e.g. "MIT OR Apache-2.0". */
  license: string
  url: string
  /** Used by the app itself rather than by one of its dependencies. */
  direct: boolean
  /** Indexes into `texts`; packages often share the same license file. */
  texts: number[]
}

interface Licenses {
  packages: LicensedPackage[]
  texts: string[]
}

/** The open-source packages inside the app, with their license texts. */
export function LicensesModal({ onClose }: { onClose: () => void }): JSX.Element {
  const { t } = useTranslation()
  const [licenses, setLicenses] = useState<Licenses | null>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<string | null>(null)

  // Half a megabyte of legal text: loaded only when someone asks for it.
  useEffect(() => {
    let active = true
    void import('@/licenses.json').then((module) => active && setLicenses(module.default))
    return () => {
      active = false
    }
  }, [])

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const found = (licenses?.packages ?? []).filter((p) => `${p.name} ${p.license}`.toLowerCase().includes(needle))
    return [
      { title: t('licenses.direct'), packages: found.filter((p) => p.direct) },
      { title: t('licenses.indirect'), packages: found.filter((p) => !p.direct) }
    ].filter((group) => group.packages.length > 0)
  }, [licenses, query, t])

  return (
    <Modal title={t('licenses.title')} onClose={onClose}>
      <p className="muted licenses-intro">{t('licenses.intro')}</p>
      {licenses === null ? (
        <span className="spinner" />
      ) : (
        <>
          <input
            type="search"
            className="licenses-search"
            value={query}
            placeholder={t('licenses.search')}
            aria-label={t('licenses.search')}
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
          />
          {groups.length === 0 && <p className="muted">{t('licenses.empty')}</p>}
          {groups.map((group) => (
            <section key={group.title} className="licenses-group">
              <h3>
                {group.title} <span className="muted">{group.packages.length}</span>
              </h3>
              {group.packages.map((item) => {
                const id = `${item.name}@${item.version}`
                return (
                  <div key={id} className="licenses-item">
                    <button
                      className="licenses-row"
                      aria-expanded={open === id}
                      onClick={() => setOpen(open === id ? null : id)}
                    >
                      <span className="licenses-name">
                        {item.name} <span className="muted mono">{item.version}</span>
                      </span>
                      <span className="muted licenses-license">{item.license}</span>
                    </button>
                    {open === id && (
                      <div className="licenses-details">
                        <button className="link" onClick={() => openExternal(item.url)}>
                          {t('licenses.source')} ↗
                        </button>
                        {item.texts.length === 0 && <p className="muted">{t('licenses.noText')}</p>}
                        {item.texts.map((index) => (
                          <pre key={index}>{licenses.texts[index]}</pre>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </section>
          ))}
        </>
      )}
    </Modal>
  )
}
