# Klyron CRM -> shared VPS (temporary domain https://crm.187-52-119-145.sslip.io)
# Run from the crm folder:  .\deploy\deploy-vps.ps1
# First time only, before this:  Get-Content deploy\vps-setup.sh -Raw | ssh root@187.52.119.145 'tr -d \"\r\" | bash -s'
#
# Isolation from MEPF Suite: only /var/www/klyron-crm and PM2 apps klyron-crm / klyron-backup are touched.
# Never use "pm2 restart all" / "pm2 delete all" on this server.
$ErrorActionPreference = "Stop"
$Vps = "root@187.52.119.145"
$App = "/var/www/klyron-crm"

Write-Host "==> [1/5] TypeScript check" -ForegroundColor Cyan
npx tsc --noEmit
if ($LASTEXITCODE -ne 0) { Write-Host "TypeScript errors, aborting." -ForegroundColor Red; exit 1 }

Write-Host "==> [2/5] Packaging" -ForegroundColor Cyan
$Tar = "$env:TEMP\klyron-crm.tar.gz"
if (Test-Path $Tar) { Remove-Item $Tar -Force }
tar -czf $Tar --exclude .git --exclude node_modules --exclude .next --exclude .claude --exclude .livekit `
  --exclude storage --exclude Reel --exclude "haraka/node_modules" --exclude "lib/generated" `
  --exclude "*.tsbuildinfo" --exclude ".env*" .
Write-Host ("Bundle: {0} MB" -f [math]::Round((Get-Item $Tar).Length / 1MB, 2)) -ForegroundColor Green

Write-Host "==> [3/5] Uploading + extracting" -ForegroundColor Cyan
scp $Tar "${Vps}:/tmp/klyron-crm.tar.gz"
Remove-Item $Tar -Force
ssh $Vps "tar -xzf /tmp/klyron-crm.tar.gz -C $App && rm /tmp/klyron-crm.tar.gz"

Write-Host "==> [4/5] Stop CRM, install, migrate, build" -ForegroundColor Cyan
# Stop only klyron-crm first: the old app must not write WhatsApp rows/login files mid-migration. Tolerates it not existing.
ssh $Vps "pm2 stop klyron-crm >/dev/null 2>&1 || true"
# Full npm ci: the build needs tailwind/typescript and migrations need the prisma CLI (devDeps).
# nice/ionice: the build yields CPU and disk to MEPF so its response times are not hit.
ssh $Vps "cd $App && nice -n 19 ionice -c3 npm ci && npm run db:deploy && node scripts/whatsapp-reset.mjs && NODE_OPTIONS=--max-old-space-size=2048 nice -n 19 ionice -c3 npm run build"
if ($LASTEXITCODE -ne 0) { Write-Host "Install/migrate/build failed; klyron-crm is STOPPED (the old app was stopped before migrating). Fix and re-run the deploy." -ForegroundColor Red; exit 1 }

Write-Host "==> [5/5] Start / restart CRM in PM2 (only klyron-* apps)" -ForegroundColor Cyan
ssh $Vps "cd $App && (pm2 describe klyron-crm >/dev/null 2>&1 && pm2 restart klyron-crm || (npm run db:seed && pm2 start deploy/ecosystem.config.cjs --only klyron-crm,klyron-backup)) && pm2 save"

Write-Host "==> Health check" -ForegroundColor Cyan
ssh $Vps "sleep 5; curl -sI https://crm.187-52-119-145.sslip.io/login | head -1; curl -sI https://mepfsuite.com | head -1; pm2 ls"
Write-Host "Live: https://crm.187-52-119-145.sslip.io" -ForegroundColor Green
