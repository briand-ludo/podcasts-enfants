import { useDeferredValue, useEffect, useRef, useState } from 'react'
import { formatDate, formatDuree, type Index } from '../data'
import { estTelecharge, useHorsLigne } from '../offline'
import { episodesDuGroupe, episodesDuPodcast, lecteur, suiteDe, useLecteur } from '../player'
import { avatarProfil, choisirProfil, estNouveau, nomProfil, podcastsVisibles, profil, useStore } from '../store'
import type { Episode } from '../types'
import { Coche, Croix, Etoile, Fleche, Horloge, Loupe, Lecture, Pause, Plus, Retour } from './Icones'

/** Pseudo-podcast : tous les épisodes visibles du profil, du plus récent au plus ancien. */
export const RECENTS = '__recents'
/** Pseudo-podcast : recherche dans les épisodes visibles du profil. */
export const RECHERCHE = '__recherche'

/** minuscules, sans accents ni ponctuation : « Noël » ≈ « noel » */
const normaliser = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** Tous les mots tapés doivent se trouver dans le titre de l'épisode ou celui de son podcast. */
function rechercher(idx: Index, episodes: Episode[], texte: string): Episode[] {
  const mots = normaliser(texte).split(' ').filter(Boolean)
  if (!mots.length) return []
  const titresPodcasts = new Map<string, string>()
  return episodes.filter((e) => {
    let tp = titresPodcasts.get(e.podcastId)
    if (tp == null) titresPodcasts.set(e.podcastId, (tp = normaliser(idx.podcasts.get(e.podcastId)?.titre ?? '')))
    const t = normaliser(e.titre) + ' ' + tp
    return mots.every((m) => t.includes(m))
  })
}

function useEnLigne() {
  const [enLigne, set] = useState(navigator.onLine)
  useEffect(() => {
    const on = () => set(true)
    const off = () => set(false)
    addEventListener('online', on)
    addEventListener('offline', off)
    return () => (removeEventListener('online', on), removeEventListener('offline', off))
  }, [])
  return enLigne
}

function Vignette({ src, className = 'vignette' }: { src: string | null; className?: string }) {
  return src ? <img className={className} src={src} alt="" loading="lazy" decoding="async" /> : <div className={`${className} vide`} />
}

const avecNouveaux = (titre: string, n: number) => (n ? `${titre}, ${n} nouveaux` : titre)

// ---------- accueil d'un profil : les podcasts ----------

export function EcranAccueil({ idx, profilId, ouvrirPodcast, ouvrirLecteur }: { idx: Index; profilId: string; ouvrirPodcast: (id: string) => void; ouvrirLecteur: () => void }) {
  useStore()
  const c = idx.catalogue
  const l = useLecteur()
  const couleur = c.profils.find((p) => p.id === profilId)?.couleur
  const photo = profil(profilId).photo
  const podcasts = podcastsVisibles(c, profilId)

  return (
    <div className="ecran" style={{ '--couleur': couleur } as React.CSSProperties}>
      <h1 className="invisible">Podcasts de {nomProfil(c, profilId)}</h1>
      <header className="entete">
        <button className="pastille-profil" onClick={() => choisirProfil(undefined)} aria-label="Changer de profil">
          {photo ? <img src={photo} alt="" /> : avatarProfil(c, profilId)}
        </button>
        <button className="bouton-rond bouton-recherche" onClick={() => ouvrirPodcast(RECHERCHE)} aria-label="Chercher un épisode">
          <Loupe taille={30} />
        </button>
      </header>

      {l.episode && (
        <button className="reprendre" onClick={() => (l.enLecture ? ouvrirLecteur() : (lecteur.lecture(), ouvrirLecteur()))} aria-label="Reprendre">
          <Vignette src={idx.image(l.episode)} className="reprendre-image" />
          <span className="reprendre-texte">
            <span className="reprendre-titre">{l.episode.titre}</span>
            <span className="barre-progression"><span style={{ width: `${l.duree ? (100 * l.temps) / l.duree : 0}%` }} /></span>
          </span>
          <span className="reprendre-bouton">{l.enLecture ? <Pause taille={34} /> : <Lecture taille={34} />}</span>
        </button>
      )}

      <div className="grille grille-podcasts">
        {(() => {
          const nouveaux = podcasts.reduce((n, p) => n + (idx.parPodcast.get(p.id) ?? []).filter((e) => estNouveau(profilId, e)).length, 0)
          return (
            <button className="tuile" onClick={() => ouvrirPodcast(RECENTS)} aria-label={avecNouveaux('Les plus récents', nouveaux)}>
              <span className="vignette vignette-recents">
                <Horloge taille={72} />
              </span>
              {nouveaux > 0 && (
                <span className="badge-nouveau" aria-label={`${nouveaux} nouveaux`}>
                  <Etoile taille={18} />
                  {nouveaux}
                </span>
              )}
            </button>
          )
        })()}
        {podcasts.map((p) => {
          const nouveaux = (idx.parPodcast.get(p.id) ?? []).filter((e) => estNouveau(profilId, e)).length
          return (
            <button key={p.id} className="tuile" onClick={() => ouvrirPodcast(p.id)} aria-label={avecNouveaux(p.titre, nouveaux)}>
              <Vignette src={p.image} />
              {nouveaux > 0 && (
                <span className="badge-nouveau" aria-label={`${nouveaux} nouveaux`}>
                  <Etoile taille={18} />
                  {nouveaux}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}

// ---------- un podcast : ses épisodes ----------

const PAR_PAGE = 40

export function EcranPodcast({ idx, profilId, podcastId, retour, ouvrirLecteur }: { idx: Index; profilId: string; podcastId: string; retour: () => void; ouvrirLecteur: () => void }) {
  useStore()
  useHorsLigne()
  const l = useLecteur()
  const enLigne = useEnLigne()
  const recents = podcastId === RECENTS
  const recherche = podcastId === RECHERCHE
  const [texte, setTexte] = useState('')
  const texteDiffere = useDeferredValue(texte)
  const podcast = recents || recherche ? undefined : idx.podcasts.get(podcastId)
  const groupes = podcast?.groupes?.length ? podcast.groupes : null
  // Groupe ouvert : celui de l'épisode en cours s'il est de ce podcast, sinon le premier (le plus récent).
  const [groupe, setGroupe] = useState(() => {
    const enCours = l.episode?.podcastId === podcastId ? l.episode.groupe : undefined
    return groupes?.find((g) => g.id === enCours)?.id ?? groupes?.[0].id ?? null
  })
  // Le catalogue est déjà trié du plus récent au plus ancien.
  const liste = groupe
    ? episodesDuGroupe(idx, podcastId, groupe)
    : recents || recherche
    ? (() => {
        const visibles = new Set(podcastsVisibles(idx.catalogue, profilId).map((p) => p.id))
        const tous = idx.liste.filter((e) => visibles.has(e.podcastId))
        return recherche ? rechercher(idx, tous, texteDiffere) : tous
      })()
    : episodesDuPodcast(idx, podcastId)
  const [nb, setNb] = useState(PAR_PAGE)
  const fin = useRef<HTMLDivElement>(null)
  const couleur = idx.catalogue.profils.find((p) => p.id === profilId)?.couleur

  useEffect(() => {
    const el = fin.current
    if (!el) return
    const obs = new IntersectionObserver((e) => e[0].isIntersecting && setNb((n) => n + PAR_PAGE), { rootMargin: '600px' })
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [podcastId])

  const changerGroupe = (id: string) => {
    setGroupe(id)
    setNb(PAR_PAGE)
    window.scrollTo(0, 0)
  }

  const p = profil(profilId)
  const jouer = (ep: Episode) => {
    if (l.episode?.id === ep.id && l.enLecture) return ouvrirLecteur()
    lecteur.jouer(ep.id, suiteDe(liste, ep.id))
    ouvrirLecteur()
  }

  return (
    <div className="ecran" style={{ '--couleur': couleur } as React.CSSProperties}>
      <header className="entete">
        <button className="bouton-rond" onClick={retour} aria-label="Retour">
          <Retour taille={30} />
        </button>
        {recherche ? (
          <label className="champ-recherche">
            <Loupe taille={22} />
            <input
              type="search"
              value={texte}
              onChange={(e) => (setTexte(e.target.value), setNb(PAR_PAGE))}
              placeholder="Chercher un épisode"
              autoFocus
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
            {texte && (
              <button type="button" onClick={() => setTexte('')} aria-label="Effacer">
                <Croix taille={16} />
              </button>
            )}
          </label>
        ) : recents ? (
          <span className="entete-image vignette-recents">
            <Horloge taille={32} />
          </span>
        ) : (
          <Vignette src={podcast?.image ?? null} className="entete-image" />
        )}
        {!recherche && <h1 className="entete-titre">{recents ? 'Les plus récents' : podcast?.titre}</h1>}
      </header>

      {groupes && (
        <nav className="groupes" aria-label="Groupes d'épisodes">
          {groupes.map((g) => (
            <button key={g.id} className={`groupe${g.id === groupe ? ' actif' : ''}`} onClick={() => changerGroupe(g.id)} aria-pressed={g.id === groupe}>
              <span className="groupe-image">
                <Vignette src={g.image ?? podcast?.image ?? null} />
                {g.emoji && <span className="groupe-emoji">{g.emoji}</span>}
              </span>
              <span className="groupe-titre">{g.titre}</span>
            </button>
          ))}
        </nav>
      )}

      {recherche && texteDiffere.trim() && (
        <p className="resultat-recherche">{liste.length ? `${liste.length} épisode${liste.length > 1 ? 's' : ''}` : 'Aucun épisode trouvé'}</p>
      )}

      <div className="grille grille-episodes">
        {liste.slice(0, nb).map((ep) => {
          const telecharge = estTelecharge(ep.id)
          const indispo = !enLigne && !telecharge
          const pos = p.positions[ep.id]
          const ecoute = !!p.ecoutes[ep.id]
          const courant = l.episode?.id === ep.id
          const rangSuite = (p.aSuivre ?? []).indexOf(ep.id) + 1
          return (
            <div key={ep.id} className="tuile-conteneur">
            <button className={`tuile tuile-episode${ecoute ? ' ecoute' : ''}${courant ? ' courant' : ''}`} disabled={indispo} onClick={() => jouer(ep)}>
              <span className="tuile-image">
                <Vignette src={idx.image(ep)} />
                {groupe && ep.numero ? <span className="badge-numero" aria-hidden>{ep.numero}</span> : null}
                {estNouveau(profilId, ep) && (
                  <span className="badge-nouveau" aria-label="Nouveau">
                    <Etoile taille={18} />
                  </span>
                )}
                {ecoute && <span className="badge-ecoute" aria-label="Déjà écouté"><Coche taille={20} /></span>}
                {telecharge && <span className="badge-telecharge" aria-label="Téléchargé"><Fleche taille={16} /></span>}
                {courant && <span className="badge-lecture">{l.enLecture ? <Pause taille={30} /> : <Lecture taille={30} />}</span>}
                {!ecoute && pos && ep.duree ? (
                  <span className="barre-progression sur-image"><span style={{ width: `${Math.min(100, (100 * pos) / ep.duree)}%` }} /></span>
                ) : null}
              </span>
              <span className="tuile-titre">{ep.titre}</span>
              <span className="tuile-duree">{[formatDate(ep.date), formatDuree(ep.duree)].filter(Boolean).join(' · ')}</span>
            </button>
            {!courant && !indispo && (
              <span className="calque-image">
                <button
                  className={`bouton-suite${rangSuite ? ' dans-la-file' : ''}`}
                  onClick={() => lecteur.basculerSuite(ep.id)}
                  aria-label={rangSuite ? `À suivre n°${rangSuite} (retirer)` : 'Écouter ensuite'}
                >
                  {rangSuite ? rangSuite : <Plus taille={24} />}
                </button>
              </span>
            )}
            </div>
          )
        })}
      </div>
      <div ref={fin} />
    </div>
  )
}
