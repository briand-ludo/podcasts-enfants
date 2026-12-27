import { useCallback, useEffect, useMemo, useState } from 'react'
import { chargerCatalogue, Index } from './data'
import { initHorsLigne, stockagePersistant, supprimer, telecharger, useHorsLigne, type Bilan } from './offline'
import { lecteur, prochainsEpisodes } from './player'
import { initStore, podcastsVisibles, profil, useStore } from './store'
import type { Catalogue } from './types'
import { EcranAccueil, EcranPodcast } from './components/Grilles'
import { EcranGerer } from './components/Gerer'
import { GrandLecteur, MiniLecteur } from './components/Lecteur'
import { EcranProfils } from './components/Profils'

/** Rangé dans l'historique du navigateur, pour que le geste « retour » défasse une seule étape. */
type Etape = { vue: Vue; lecteur: boolean }
type Vue = { ecran: 'accueil' } | { ecran: 'podcast'; id: string } | { ecran: 'gerer' }

export default function App() {
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null)
  const [erreur, setErreur] = useState<string | null>(null)
  const [vue, setVue] = useState<Vue>({ ecran: 'accueil' })
  const [lecteurOuvert, setLecteurOuvert] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const store = useStore()
  const horsLigne = useHorsLigne()
  const idx = useMemo(() => (catalogue ? new Index(catalogue, store.afficherAnnonces) : null), [catalogue, store.afficherAnnonces])

  useEffect(() => {
    Promise.all([chargerCatalogue(), initStore(), initHorsLigne()])
      .then(([c]) => setCatalogue(c))
      .catch((e) => setErreur(String(e)))
  }, [])

  // Changement de profil → le lecteur reprend là où ce profil s'était arrêté.
  const profilId = store.pret && idx ? store.dernierProfil : undefined
  useEffect(() => {
    if (idx) {
      lecteur.attacher(idx)
      lecteur.ouvrirProfil(profilId)
    }
    setVue((v) => (v.ecran === 'gerer' ? v : { ecran: 'accueil' }))
    setLecteurOuvert(false)
  }, [profilId, idx])

  // Bouton « retour » d'iOS / Android : lecteur → podcast → accueil, une étape à la fois.
  useEffect(() => {
    // Après un rechargement, on repart de l'accueil : l'étape gardée par le navigateur n'est plus la bonne.
    history.replaceState(null, '')
    const surRetour = (e: PopStateEvent) => {
      const etape = e.state as Etape | null
      setLecteurOuvert(etape?.lecteur ?? false)
      setVue(etape?.vue ?? { ecran: 'accueil' })
    }
    addEventListener('popstate', surRetour)
    return () => removeEventListener('popstate', surRetour)
  }, [])
  const aller = (v: Vue) => {
    if (v.ecran !== 'accueil') history.pushState({ vue: v, lecteur: false } satisfies Etape, '')
    setVue(v)
  }
  const ouvrirLecteur = () => {
    if (lecteurOuvert) return
    history.pushState({ vue, lecteur: true } satisfies Etape, '')
    setLecteurOuvert(true)
  }

  const pourLaRoute = useCallback(async () => {
    if (!idx || horsLigne.enCours) return
    const c = idx.catalogue
    stockagePersistant(true)
    // Ménage : retirer ce que tous les enfants ont déjà écouté.
    const ecoutesParTous = Object.keys(horsLigne.telecharges).filter((id) => c.profils.every((p) => profil(p.id).ecoutes[id]))
    if (ecoutesParTous.length) await supprimer(ecoutesParTous)
    const aTelecharger = c.profils.flatMap((p) =>
      prochainsEpisodes(idx, p.id, podcastsVisibles(c, p.id).map((x) => x.id), 5),
    )
    setMessage('Téléchargement en cours…')
    let b: Bilan
    try {
      b = await telecharger(aTelecharger, (e) => idx.image(e))
    } catch (e) {
      return setMessage(`😕 Le téléchargement s'est arrêté : ${(e as Error).message}`)
    }
    const bloques = b.cors.map((id) => idx.podcasts.get(id)?.titre ?? id)
    setMessage(
      [
        `🚗 ${b.ok + b.dejaLa} épisode(s) prêts hors-ligne` + (b.ok ? ` (${b.ok} nouveaux)` : ''),
        bloques.length ? `Streaming seul : ${bloques.join(', ')}` : '',
        b.erreurs ? `${b.erreurs} échec(s) réseau : relance « Pour la route » pour les reprendre` : '',
        b.plein ? "Plus de place sur l'iPhone : supprime des téléchargements dans Gérer" : '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
  }, [idx, horsLigne])

  useEffect(() => {
    if (!message || horsLigne.enCours) return
    const t = setTimeout(() => setMessage(null), 6000)
    return () => clearTimeout(t)
  }, [message, horsLigne.enCours])

  if (erreur) return <div className="ecran centre">😕<p>{erreur}</p><button className="bouton-principal" onClick={() => location.reload()}>Réessayer</button></div>
  if (!idx || !store.pret) return <div className="ecran centre"><div className="chargement" /></div>

  const enCours = horsLigne.enCours
  const bandeau = (enCours || message) && (
    <div className="bandeau" role="status" onClick={() => !enCours && setMessage(null)}>
      {enCours ? `🚗 Téléchargement ${Math.min(enCours.fait + 1, enCours.total)}/${enCours.total}${enCours.episode ? ` · ${enCours.episode}` : ''}` : message}
    </div>
  )

  let contenu
  if (vue.ecran === 'gerer') contenu = <EcranGerer idx={idx} fermer={() => history.back()} pourLaRoute={pourLaRoute} />
  else if (!profilId) contenu = <EcranProfils catalogue={idx.catalogue} ouvrirGerer={() => aller({ ecran: 'gerer' })} pourLaRoute={pourLaRoute} />
  else if (vue.ecran === 'podcast')
    contenu = <EcranPodcast idx={idx} profilId={profilId} podcastId={vue.id} retour={() => history.back()} ouvrirLecteur={ouvrirLecteur} />
  else contenu = <EcranAccueil idx={idx} profilId={profilId} ouvrirPodcast={(id) => aller({ ecran: 'podcast', id })} ouvrirLecteur={ouvrirLecteur} />

  return (
    <>
      <main>{contenu}</main>
      {profilId && vue.ecran !== 'gerer' && !lecteurOuvert && <MiniLecteur idx={idx} ouvrir={ouvrirLecteur} />}
      {profilId && lecteurOuvert && <GrandLecteur idx={idx} fermer={() => history.back()} />}
      {bandeau}
    </>
  )
}
