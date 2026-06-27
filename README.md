# 🎯 Offer Decoder

**Analyseur intelligent d'offres d'affiliation** — Extrait et analyse automatiquement les détails d'une offre à partir d'une URL ou d'une capture d'écran.

## 📋 Fonctionnalités

- **Extraction automatique** depuis n'importe quelle URL d'offre
- **Analyse OCR** de captures d'écran (images)
- **Crawling intelligent** avec Cloudflare Browser Rendering
- **Analyse IA** avec Claude Sonnet (OpenRouter)
- **Base de données SQLite** pour historique des offres
- **Interface web** simple et rapide

## 🚀 Installation

### Prérequis

- Node.js 18+
- npm ou yarn
- Clés API (voir Configuration)

### Installation rapide

```bash
# Cloner le repo
git clone https://github.com/bastienb7/offer-decoder.git
cd offer-decoder

# Installer les dépendances
npm install

# Configurer les secrets
cp .env.example .env
nano .env

# Lancer le serveur
npm start
```

Le serveur démarre sur `http://localhost:3003`

## 🔑 Configuration des secrets

### 1. Créer le fichier `.env`

```bash
cp .env.example .env
```

### 2. Ajouter vos clés API

```env
# OpenRouter (Claude Sonnet pour analyse)
OPENROUTER_KEY=votre_cle_openrouter

# Cloudflare Browser Rendering (pour crawling)
CF_ACCOUNT_ID=votre_account_id_cloudflare
CF_API_TOKEN=votre_token_cloudflare

# Port du serveur
PORT=3003

# Token d'authentification (optionnel)
AUTH_TOKEN=votre_token_secret
```

### 3. Obtenir les clés API

#### OpenRouter (Claude)
1. Aller sur https://openrouter.ai/
2. Créer un compte et ajouter des crédits
3. Copier votre clé API
4. **Coût** : ~$0.50 par analyse

#### Cloudflare Browser Rendering
1. Aller sur https://dash.cloudflare.com/
2. Workers & Pages → Browser Rendering
3. Copier Account ID et créer un API Token
4. **Gratuit** en beta (avec Workers)

## 📖 Utilisation

### Interface Web

1. Ouvrir `http://localhost:3003`
2. **Option A** : Coller l'URL d'une offre d'affiliation
3. **Option B** : Upload une capture d'écran (PNG/JPG)
4. Cliquer sur "Analyser"
5. Attendre 10-30 secondes
6. Voir le rapport détaillé

### Exemple d'analyse

```json
{
  "offer_name": "Weight Loss Supplement",
  "network": "ClickBank",
  "payout": "$45",
  "payout_type": "CPA",
  "geography": ["US", "CA", "UK"],
  "vertical": "Nutra",
  "traffic_sources": ["Email", "Native Ads", "SEO"],
  "restrictions": ["No rebills allowed"],
  "strengths": ["High conversion rate", "Strong brand"],
  "weaknesses": ["Competitive niche", "Strict compliance"]
}
```

## 🛠️ Développement

### Structure du projet

```
offer-decoder/
├── server.mjs          # Serveur Express + routes
├── public/
│   └── index.html      # Interface web
├── data/
│   └── offers.db       # Base SQLite
├── uploads/            # Images uploadées
├── .env.example
├── package.json
└── README.md
```

### Lancer en développement

```bash
# Mode watch
npm run dev

# Ou avec nodemon
nodemon server.mjs
```

### Déploiement

```bash
# Avec PM2
pm2 start server.mjs --name offer-decoder
pm2 save

# Variables d'environnement
export OPENROUTER_KEY="..."
export CF_ACCOUNT_ID="..."
export CF_API_TOKEN="..."
```

## 🔒 Sécurité

### ⚠️ Important

- **Ne jamais commit `.env`** dans Git
- `.gitignore` exclut automatiquement `.env`
- Régénérer les clés si exposées
- Utiliser `AUTH_TOKEN` en production

### Variables d'environnement

```bash
# Sur le serveur
export OPENROUTER_KEY="sk-or-v1-..."
export CF_ACCOUNT_ID="..."
export CF_API_TOKEN="..."

# Avec PM2
pm2 start server.mjs --name offer-decoder --env production
```

## 💰 Coûts estimés

| Service | Coût |
|---------|------|
| OpenRouter (Claude Sonnet) | ~$0.50 par analyse |
| Cloudflare Browser Rendering | Gratuit (beta) |
| VPS (optionnel) | ~$5/mois |

**Budget pour 100 analyses/mois** : ~$50

## 🐛 Troubleshooting

### Erreur "OpenRouter error 401"
- Vérifier `OPENROUTER_KEY` dans `.env`
- Vérifier les crédits OpenRouter

### Erreur Cloudflare
- Vérifier `CF_ACCOUNT_ID` et `CF_API_TOKEN`
- Activer Browser Rendering dans Cloudflare Dashboard

### Le serveur ne démarre pas
```bash
# Vérifier les logs
npm start

# Avec détails
DEBUG=* npm start
```

## 📝 Changelog

### v1.0.0 (2026-03-12)
- ✅ Extraction depuis URL
- ✅ Analyse OCR d'images
- ✅ Crawling Cloudflare
- ✅ Analyse Claude Sonnet
- ✅ Base de données SQLite
- ✅ Interface web

## 📄 Licence

MIT License

## 👤 Auteur

**Bastien Bricout** - [@bastienbricout](https://github.com/bastienb7)

## 🤝 Contribution

Les contributions sont bienvenues ! Ouvrir une issue ou pull request.

---

Made with 🎯 by Bastien
