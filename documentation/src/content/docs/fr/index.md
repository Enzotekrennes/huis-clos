---
title: Vue d'ensemble
description: Ce que fait cette messagerie web pédagogique chiffrée de bout en bout, à qui elle s'adresse et par où commencer la lecture.
banner:
  content: 'Projet pédagogique, non audité : ne l’utilisez pas pour des échanges sensibles.'
---

:::danger[Projet pédagogique, non audité]
Ce projet existe pour être lu, lancé et compris. Personne ne l'a audité, il s'écarte volontairement du protocole Signal sur plusieurs points, et il garde les clés privées lisibles dans le navigateur pour pouvoir les afficher. Ne l'utilisez pas pour des échanges sensibles. La page [Modèle de menace et limites connues](/fr/threat-model/) dit précisément ce qu'il ne protège pas.
:::

## Ce que c'est

Une messagerie web minimale, chiffrée de bout en bout, construite sur le modèle du protocole Signal :

- **X3DH** ouvre une session avec quelqu'un qui peut être hors ligne ;
- le **Double Ratchet** donne à chaque message sa propre clé ;
- un **relais** fait passer les messages et ne stocke jamais que des clés publiques et du texte chiffré.

Deux onglets du navigateur jouent Alice et Bob. Chaque onglet génère ses clés sur place, chiffre avant d'envoyer et déchiffre après réception. Le relais est un Worker Cloudflare avec un Durable Object par salle ; il ne détient aucune clé privée et ne peut lire aucun message.

![Deux onglets côte à côte, celui d'Alice et celui de Bob, chacun avec la vue serveur sous la conversation : Alice écrit, la vue serveur liste une enveloppe chiffrée, Bob lit le message et répond.](../../../../../docs/assets/demo.gif)

L'enregistrement montre l'interface en français, sa langue par défaut. Un sélecteur dans l'en-tête la passe en anglais.

## À qui il s'adresse

- Aux développeurs et aux étudiants qui veulent voir comment fonctionne le chiffrement de bout en bout, message par message, sur du vrai code plutôt que sur un schéma.
- À ceux qui lisent le code : le protocole est une petite bibliothèque TypeScript sans aucune dépendance au DOM ni au réseau, avec des vecteurs de test publiés.

Ce n'est pas un produit, ni une bibliothèque à réutiliser dans un produit.

## Ce qu'on peut faire dans l'app

1. Créer une salle et ouvrir son lien dans un second onglet : un onglet est Alice, l'autre Bob.
2. Écrire à quelqu'un qui est hors ligne : la session s'ouvre sans lui.
3. Activer le mode pédagogique (**Pédagogie**) pour voir, sous chaque message, la clé de chaîne, l'en-tête, le texte chiffré et une phrase qui les explique.
4. Ouvrir la **Vue serveur** pour lire ce que détient le relais, lu dans ses propres tables.
5. Comparer les **numéros de sécurité**, puis laisser un troisième onglet prendre le rôle d'**intrus**, avec un relais qui annonce être devenu malveillant.
6. **Simuler un vol de clé** et voir quels messages une copie de l'état de la session permet de lire.

L'app a aussi deux pages de contexte, l'une sur les propositions d'analyse côté client (« Chat Control et le chiffrement de bout en bout »), l'autre sur les données qu'elle manipule (« Données et confidentialité »).

## Par où continuer

| Vous voulez…                        | Lisez                                                                      |
| ----------------------------------- | -------------------------------------------------------------------------- |
| Lancer l'app et ses tests           | [Démarrage](/fr/getting-started/)                                          |
| Comprendre la cryptographie         | [Le protocole en bref](/fr/protocol/overview/), puis les pages qui suivent |
| Savoir ce que le serveur peut voir  | [Ce que voit le relais](/fr/protocol/relay-visibility/)                    |
| Vous repérer dans le code           | [Architecture](/fr/architecture/) et [Le relais](/fr/relay/)               |
| Savoir pourquoi un choix a été fait | [Décisions de conception](/fr/decisions/)                                  |
| Savoir ce qui n'est pas protégé     | [Modèle de menace et limites connues](/fr/threat-model/)                   |
| Le mettre en ligne                  | [Déploiement](/fr/deployment/) et [Exploitation](/fr/operations/)          |
| Chercher une fonction ou un type    | [Référence d'API](/fr/reference/)                                          |

## Licence

MIT. Auteur : Enzo Monnier.
