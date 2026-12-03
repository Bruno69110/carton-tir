# Carton — Pistolet 10 m

Prototype web adaptatif pour pointer des cartons de pistolet 10 m depuis un ordinateur ou un téléphone. Les images sont traitées dans le navigateur et ne sont envoyées à aucun serveur.
Les images et les impacts courants restent en mémoire le temps de la session ; recharger la page efface le pointage en cours. Les séries enregistrées sont conservées dans le stockage local du navigateur, sans la photo.

## Démarrer

Ouvrir `index.html` dans un navigateur récent. Aucune installation ni dépendance n’est nécessaire. Le bouton « Prendre une photo » ouvre l’aperçu caméra du navigateur sur PC et téléphone. Le navigateur doit autoriser l’accès caméra ; si l’accès est bloqué, utiliser HTTPS ou localhost, ou choisir un fichier à importer.

## Scanner une série de cartons (PC)

Sur ordinateur avec Chrome ou Edge, le bouton « Surveiller un dossier » relie l’application au dossier où le logiciel du scanner enregistre ses images (JPEG couleur, 200 dpi conseillés). Toutes les 2 secondes, chaque nouvelle image est importée comme un carton et analysée automatiquement. Le carton en cours de vérification n’est jamais remplacé : les nouveaux scans attendent dans la liste. « Enregistrer la série » ou « Ajouter cette série au match » marque le carton d’un ✓ et affiche le suivant à vérifier ; en match, il reçoit le numéro suivant de la plage. Au démarrage, si le dossier contient déjà des images, l’application propose de les importer aussi. Le dossier est seulement lu : rien n’y est modifié ni supprimé.

Les scans peuvent aussi arriver en PDF, par « + Ajouter » ou dans le dossier surveillé. Chaque page est convertie en image à 200 dpi ; les pages sans cible (verso d’un scan recto/verso, page blanche) sont ignorées automatiquement, et chaque page portant une cible devient un carton analysé. La bibliothèque de lecture PDF (pdf.js) est chargée depuis cdnjs au premier import d’un PDF : une connexion Internet est alors nécessaire, mais le PDF lui-même reste sur l’appareil.

## Installer sur Android

L’application est une PWA : pour l’installer, publier tous les fichiers du dossier sur un hébergement statique HTTPS, puis ouvrir son adresse dans Chrome sur Android et choisir « Installer l’application » ou « Ajouter à l’écran d’accueil ». Ouvrir directement `index.html` sur le PC (`file://`) ne donne pas une adresse accessible au téléphone.

L’hébergement ne reçoit que les fichiers de l’application. Les photos sont traitées dans le navigateur et ne sont pas envoyées ni mises en cache par le service worker. Les séries enregistrées restent dans le stockage local du navigateur de l’appareil et ne sont pas synchronisées entre le téléphone et le PC.

## Utilisation

1. Importer une image (plusieurs fichiers peuvent être ajoutés ; chaque fichier représente un carton).
2. Facultatif : sélectionner « Recadrer ». Le cadre bleu indique la zone proposée autour du disque noir central ; glisser sur l’image permet de dessiner une autre zone. « Créer le recadrage » ajoute une nouvelle image et conserve l’original.
3. Utiliser les boutons − et + sur la photo pour zoomer uniquement l’image et les repères ; toucher le pourcentage pour revenir à 100 %. Le recadrage automatique peut d’abord recentrer la cible.
4. Facultatif : cliquer sur « Analyser » pour estimer le centre et la taille de la cible, puis repérer les trous par contraste local : sombres sur le papier, clairs dans le disque noir. Les grandes zones peuvent être réparties approximativement en plusieurs repères ; vérifier les positions et le nombre, puis corriger manuellement si nécessaire.
5. Si l’analyse ne convient pas, cliquer au centre de la cible, puis sur le bord extérieur du cercle 1. Le bord extérieur noir du cercle 7 peut aussi servir de repère : l’application le convertit en cercle 1 quand elle reconnaît le disque noir.
6. Sélectionner « Impacts » et cliquer au centre de chaque impact ; le curseur circulaire représente un diamètre de 4,5 mm à l’échelle du carton.
7. Choisir le nombre de « Plombs par carton » : 2 ou 5 en match, 10 à l’entraînement. Le dernier choix est mémorisé. L’analyse automatique ne propose pas plus de repères que ce nombre, le compteur affiche par exemple « 3/5 tirs », et l’enregistrement demande confirmation si le nombre de tirs pointés ne correspond pas. Au démarrage d’un match, ce réglage est demandé et le numéro du dernier carton est proposé automatiquement (30 cartons à 2 plombs, 12 à 5 plombs).
8. Facultatif : saisir le numéro imprimé sur le carton dans le champ « Numéro imprimé sur le carton ». Il est conservé avec la série pour faciliter son classement ; il n’est pas lu automatiquement. Pour un match, démarrer un match de 60 plombs et indiquer les numéros du premier et du dernier carton. Chaque série ajoutée reçoit le numéro suivant, quel que soit le club ; « Démarrer sans plage » permet une saisie manuelle. « Enregistrer la série » conserve un carton seul, par exemple pour l’entraînement. Utiliser « Ajouter cette série au match » pour cumuler les cartons ; le total et le nombre de plombs se mettent à jour. Un dépassement de 60 reste autorisé et signalé. Démarrer un nouveau match termine le match précédent.
9. Les séries et matchs restent consultables dans l’historique local, sans enregistrer les photos. Pour garder une copie ailleurs, cliquer sur « Exporter la sauvegarde (JSON) » ou sur « Exporter pour Excel (CSV) ». Dans Excel, ouvrir le fichier CSV téléchargé ; choisir le point-virgule comme séparateur si demandé. Les exports ne contiennent pas les photos ni les coordonnées des impacts ; ils comprennent le numéro du carton s’il a été saisi.
10. Supprimer un impact avec « × » ou une série de l’historique avec son bouton de suppression.

Sur téléphone, le repère de pointage apparaît au-dessus du doigt. Maintenir le doigt, glisser pour ajuster le repère, puis le relâcher pour valider.

Avec au moins deux impacts pointés, le cercle cyan entoure le groupement et « CV » marque son centre moyen. Le trait cyan montre visuellement son décalage par rapport au centre réel de la cible, marqué par la croix verte. Ce repère est une aide visuelle ; il n’indique pas encore le décalage en millimètres ni une correction de visée.

Le recadrage automatique repère le grand disque sombre au centre de la cible pour proposer une zone autour des anneaux. L’analyse expérimentale estime le centre et l’échelle depuis ce disque, puis cherche les perforations par contraste local : trous sombres sur le papier et trous plus clairs dans le disque noir, y compris en éclairage faible. Elle tente d’écarter les anneaux imprimés et les zones trop grandes ou allongées, et limite ses propositions au nombre de plombs par carton choisi. Cette détection reste une aide, pas une garantie : vérifiez toujours le nombre et la position des tirs sur la photo, et ajoutez ou corrigez les repères manuellement. Les zones plus grandes qu’un impact peuvent être réparties en plusieurs centres estimés ; cette séparation reste approximative. Un « ? » sur le carton et dans la grille signale un centre estimé dans un groupe fusionné ou un impact dont le bord est à moins de 0,75 mm d’une ligne de score. Le recadrage ne redresse pas la perspective et ne peut pas recréer une partie coupée de la photo ; son rectangle peut être redessiné manuellement. Le calcul utilise un rayon extérieur nominal de 77,75 mm, un rayon de 10 de 5,75 mm, un espacement radial de 8 mm entre les anneaux et un rayon de plomb de 2,25 mm. Ainsi, le trou compte dans l’anneau supérieur si son bord touche la ligne. Le cercle intérieur du 10 appartient au même anneau 10. Les impacts proches d’une limite et les résultats doivent être vérifiés avant tout usage sportif.
