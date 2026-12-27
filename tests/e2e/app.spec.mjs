import { readFile } from 'node:fs/promises'
import { expect, test } from './serveur.mjs'

const lire = (page, cle) =>
  page.evaluate(
    (cle) =>
      new Promise((ok) => {
        const q = indexedDB.open('keyval-store')
        q.onsuccess = () => (q.result.transaction('keyval').objectStore('keyval').get(cle).onsuccess = (e) => ok(e.target.result))
      }),
    cle,
  )
const ouvrir = async (app, podcast) => {
  await app.locator('.tuile-profil').first().click()
  await app.getByRole('button', { name: podcast }).first().click()
  await app.locator('.tuile-episode').first().waitFor()
}
const enLecture = (app) => app.waitForFunction(() => window.__audio?.duration > 0 && !window.__audio.paused)
const allerALaFin = async (app) => {
  await enLecture(app)
  await app.evaluate(() => (window.__audio.currentTime = window.__audio.duration - 0.3))
}
const route = (app) => app.getByRole('button', { name: 'Pour la route' }).click()
const gerer = async (app) => {
  const b = await app.locator('.bouton-appui-long').boundingBox()
  await app.mouse.move(b.x + 20, b.y + 20)
  await app.mouse.down()
  await app.locator('.ecran-gerer').waitFor()
  await app.mouse.up()
}
const titre = (app) => app.locator('.grand-titre')

test('lecture enchaînée : la file « + » passe devant, puis la liste reprend', async ({ app }) => {
  await ouvrir(app, /^Contes/)
  await app.locator('.tuile-episode').first().click()
  await enLecture(app)
  await app.getByRole('button', { name: 'Réduire' }).click()
  await app.locator('.tuile-conteneur').nth(4).locator('.bouton-suite').click()
  await app.locator('.mini-infos').click()
  await allerALaFin(app)
  await expect(titre(app)).toHaveText('Conte 6')
  await allerALaFin(app)
  await expect(titre(app)).toHaveText('Conte 3') // Conte 2 est une annonce, masquée
})

test('réécouter le dernier épisode ne casse pas l’enchaînement', async ({ app }) => {
  await ouvrir(app, /^Contes/)
  const dernier = app.locator('.tuile-conteneur').last()
  await dernier.locator('.tuile-episode').click()
  await allerALaFin(app)
  await app.waitForFunction(() => window.__audio.paused)
  await app.getByRole('button', { name: 'Réduire' }).click()
  await app.locator('.bouton-suite').first().click()
  await dernier.locator('.tuile-episode').click()
  await allerALaFin(app)
  await expect(titre(app)).toHaveText('Conte 1')
})

test('reprise : la position est gardée après fermeture, et propre à chaque enfant', async ({ app }) => {
  await ouvrir(app, /^Contes/)
  await app.locator('.tuile-episode').first().click()
  await enLecture(app)
  await app.evaluate(() => (window.__audio.currentTime = 12))
  await app.locator('.grand-lecteur .bouton-lecture').click()
  await expect.poll(async () => (await lire(app, 'profils')).petit.positions['contes-1']).toBeGreaterThan(11)
  await app.reload()
  await expect(app.locator('.reprendre-titre')).toHaveText('Conte 1')
  expect((await lire(app, 'profils')).grand).toBeUndefined()
})

test('curseur : au clavier et à VoiceOver, la position change tout de suite', async ({ app }) => {
  await ouvrir(app, /^Contes/)
  await app.locator('.tuile-episode').first().click()
  await enLecture(app)
  await app.locator('.grand-lecteur .bouton-lecture').click()
  await app.getByLabel('Position').focus()
  for (let i = 0; i < 6; i++) await app.keyboard.press('ArrowRight')
  await expect.poll(() => app.evaluate(() => window.__audio.currentTime)).toBeGreaterThan(5)
})

test('retour : lecteur, puis podcast, puis accueil', async ({ app }) => {
  await ouvrir(app, /^Saisons/)
  await app.locator('.groupe', { hasText: 'Saison 1' }).click()
  await app.locator('.tuile-episode').first().click()
  await titre(app).waitFor()
  await app.goBack()
  await expect(titre(app)).toHaveCount(0)
  await expect(app.locator('.groupe.actif')).toHaveText(/Saison 1/)
  await app.goBack()
  await expect(app.locator('.grille-podcasts')).toBeVisible()
})

test('annonces : masquées partout, affichables dans Gérer', async ({ app }) => {
  await gerer(app)
  await app.getByLabel(/bandes-annonces/).check()
  await app.getByRole('button', { name: 'Retour' }).click()
  await ouvrir(app, /^Contes/)
  await expect(app.locator('.tuile-titre', { hasText: 'Bande-annonce' })).toHaveCount(1)
  await app.reload()
  await app.locator('.pastille-profil').click()
  await gerer(app)
  await app.getByLabel(/bandes-annonces/).uncheck()
  await app.getByRole('button', { name: 'Retour' }).click()
  await ouvrir(app, /^Saisons/)
  await expect(app.locator('.groupe')).toHaveText([/Saison 2/, /Saison 1/])
  await app.goBack()
  await app.getByRole('button', { name: 'Chercher un épisode' }).click()
  await app.getByPlaceholder('Chercher un épisode').fill('annonce')
  await expect(app.getByText('Aucun épisode trouvé')).toBeVisible()
})

test('Pour la route : une coupure est retentée et ne bloque pas le podcast', async ({ app, site }) => {
  site.audio.mode = 'panne'
  await route(app)
  await expect.poll(() => site.audio.demandes.length).toBeGreaterThan(0)
  site.audio.mode = 'ok'
  await expect(app.locator('.bandeau')).toContainText('prêts hors-ligne', { timeout: 15_000 })
  await expect(app.locator('.bandeau')).not.toContainText('Streaming seul')
  expect(await lire(app, 'cors-bloques')).toEqual({})
  expect(Object.keys(await lire(app, 'hors-ligne')).length).toBe(5)
})

test('Pour la route : une coupure au milieu d’un fichier n’arrête pas les suivants', async ({ app, site }) => {
  site.audio.mode = 'coupe-au-milieu'
  await route(app)
  await expect.poll(() => new Set(site.audio.demandes).size, { timeout: 15_000 }).toBeGreaterThan(1) // 1er abandonné, 2e entamé
  site.audio.mode = 'ok'
  await expect(app.locator('.bandeau')).toContainText('échec(s) réseau', { timeout: 15_000 })
  expect(Object.keys(await lire(app, 'hors-ligne')).length).toBe(4)
})

test('Pour la route : un vrai refus de l’hébergeur est signalé, puis retesté', async ({ app, site }) => {
  site.audio.cors = false
  await route(app)
  await expect(app.locator('.bandeau')).toContainText('Streaming seul : ', { timeout: 15_000 })
  expect(Object.keys(await lire(app, 'cors-bloques')).sort()).toEqual(['contes', 'saisons'])
  site.audio.cors = true
  await route(app)
  await expect(app.locator('.bandeau')).toContainText('(5 nouveaux)', { timeout: 15_000 })
  expect(await lire(app, 'cors-bloques')).toEqual({})
})

test('sauvegarde : enregistrer puis restaurer, fichier étranger refusé', async ({ app }) => {
  app.on('dialog', (d) => d.accept())
  await app.evaluate(() => (navigator.canShare = () => false)) // sinon la feuille de partage s'ouvre
  await gerer(app)
  await app.getByLabel('Prénom').first().fill('Zoé')
  const [f] = await Promise.all([app.waitForEvent('download'), app.getByRole('button', { name: 'Enregistrer' }).click()])
  const contenu = await readFile(await f.path(), 'utf8')
  expect(contenu).not.toContain('github')
  await app.getByLabel('Prénom').first().fill('Autre')
  const choisir = app.locator('input[accept*="json"]')
  await choisir.setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"format":"autre"}') })
  await expect(app.getByText("n'est pas une sauvegarde")).toBeVisible()
  await expect(app.getByLabel('Prénom').first()).toHaveValue('Autre')
  await choisir.setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from(contenu) })
  await expect(app.getByText('Sauvegarde restaurée')).toBeVisible()
  await expect(app.getByLabel('Prénom').first()).toHaveValue('Zoé')
  await app.reload()
  await expect(app.locator('.nom-profil').first()).toHaveText('Zoé')
})

test.describe('avec le service worker', () => {
  test.use({ serviceWorkers: 'allow' })

  test('une mise à jour n’interrompt pas un téléchargement', async ({ app, site }) => {
    await app.waitForFunction(() => navigator.serviceWorker.controller)
    await app.reload()
    await app.locator('.tuile-profil').first().waitFor()
    site.audio.mode = 'lent'
    await route(app)
    await expect(app.locator('.bandeau')).toContainText('Téléchargement')
    await app.evaluate(() => {
      window.__meme = true
      // 8 s après l'ouverture, l'app attend le passage en arrière-plan pour se recharger
      const maintenant = Date.now
      Date.now = () => maintenant() + 10_000
      navigator.serviceWorker.dispatchEvent(new Event('controllerchange'))
      Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(app.locator('.bandeau')).toContainText('5 épisode(s) prêts', { timeout: 15_000 })
    expect(await app.evaluate(() => window.__meme)).toBe(true)
  })

  test('hors ligne : l’app démarre et joue un épisode téléchargé', async ({ app, site }) => {
    await app.waitForFunction(() => navigator.serviceWorker.controller)
    await app.reload()
    await app.locator('.tuile-profil').first().waitFor()
    await route(app)
    await expect(app.locator('.bandeau')).toContainText('5 épisode(s) prêts', { timeout: 15_000 })
    site.audio.mode = 'panne'
    await app.context().setOffline(true)
    await app.reload()
    await ouvrir(app, /^Contes/)
    await app.locator('.tuile-episode:not([disabled])').first().click()
    await enLecture(app)
    expect(await app.evaluate(() => window.__audio.src)).toContain('audio-hors-ligne')
  })
})
