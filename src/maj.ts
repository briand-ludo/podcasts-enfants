// Mise à jour automatique de l'app installée sur l'iPhone.
// Le service worker télécharge la nouvelle version en arrière-plan ; on recharge la page pour l'utiliser,
// mais jamais pendant qu'un épisode joue ou se télécharge : au lancement (s'il arrive vite) ou quand l'app passe en arrière-plan.
import { telechargementEnCours } from './offline'
import { lecteur } from './player'

export function installerMiseAJour() {
  if (!('serviceWorker' in navigator)) return
  const sw = navigator.serviceWorker
  const debut = Date.now()
  let prete = false
  const recharger = () => {
    if (prete && !lecteur.etat.enLecture && !telechargementEnCours()) location.reload()
  }
  // Une nouvelle version a pris la main (il y en avait déjà une avant : ce n'est pas la première installation).
  const avait = !!sw.controller
  sw.addEventListener('controllerchange', () => {
    if (!avait || prete) return
    prete = true
    if (Date.now() - debut < 8000) recharger() // l'app vient de s'ouvrir : on recharge tout de suite
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') recharger()
    // L'app revient au premier plan (iOS la garde parfois ouverte des jours) : on regarde s'il y a du neuf.
    else sw.getRegistration().then((r) => r?.update()).catch(() => {})
  })
}
