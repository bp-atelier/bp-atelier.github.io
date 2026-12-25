BP Atelier — GitHub Pages Live Upload Guide
==========================================

Folder contents:
- index.html             -> Your live storefront (https://bp-atelier.github.io/)
- catalog.json           -> Single source of truth for your apps, contact links, & legal text
- admin-panel/index.html -> Password-protected Admin Panel (https://bp-atelier.github.io/admin-panel/)
- assets/                -> Lightweight starter images used by the hero and sample PWA

How to publish in your browser (no coding needed):
1. Open your repository: https://github.com/bp-atelier/bp-atelier.github.io
2. Click "Add file" -> "Upload files".
3. Drag ALL files and folders from this zip (index.html, catalog.json, admin-panel, assets) into the upload box.
4. Click "Commit changes".
5. Wait ~1-2 minutes, then visit:
   - Storefront:  https://bp-atelier.github.io/
   - Admin Panel: https://bp-atelier.github.io/admin-panel/ (default passphrase: bp-atelier — change it in the Security tab right away!)

Updating your Contact/UPI/About info later:
- Open /admin-panel/, unlock it, go to "GitHub Sync & Publish", paste your Fine-Grained Token (Contents: Read & Write on bp-atelier.github.io), edit your details, and click "Save & Publish catalog.json Live".
