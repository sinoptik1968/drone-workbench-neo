#!/bin/bash
# Drone Workbench (или Drone Workbench Next / Check — по имени этого файла: «Установить Drone Workbench Next …»):
# ставит новую версию в «Программы» вместо старой, сам убирает в Корзину старые копии ЭТОЙ программы (другие не трогает),
# снимает с программы карантин macOS, проверяет подпись и открывает программу — и проверяет, что она открылась.
# Логи и паспорта дронов (папка «Drone Workbench» в домашней папке) и настройки программы не трогаются.
# Двойной щелчок по этому файлу. Всё, что видно в окне, пишется в «Отчёт установки.txt» рядом с этим файлом
# (если туда нельзя писать — на Рабочий стол). Этот отчёт можно прислать, если что-то не получилось.

cd "$(dirname "$0")" || exit 1
HERE=$(pwd)
APPS="${DW_APPS:-/Applications}"
# Какую программу ставим: «… Drone Workbench Next …» в имени файла — Next, иначе основную.
APP="Drone Workbench"
case "$(basename "$0")" in *"Workbench Neo"*) APP="Drone Workbench Neo" ;; *"Workbench Next"*) APP="Drone Workbench Next" ;; *"Workbench Check"*) APP="Drone Workbench Check" ;; esac
TARGET="$APPS/$APP.app"
TRASH="${DW_TRASH:-$HOME/.Trash}"
REPORT="$HERE/Отчёт установки.txt"
[ "$APP" != "Drone Workbench" ] && REPORT="$HERE/Отчёт установки ${APP#Drone Workbench }.txt"
touch "$REPORT" 2>/dev/null || REPORT="$HOME/Desktop/Отчёт установки $APP.txt"
exec > >(tee -a "$REPORT") 2>&1

pause() { echo; echo "Отчёт: $REPORT"; read -r -p "Нажмите Enter, чтобы закрыть окно." _; }
fail() { echo; echo "$@"; pause; exit 1; }
version() { /usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" "$1/Contents/Info.plist" 2>/dev/null; }
running() { pgrep -f "/$APP\.app/Contents/MacOS/" >/dev/null; }
# Это копия ЭТОЙ программы (а не другой из трёх)? «Drone Workbench 0.35.2 для Mac.zip», «Drone Workbench.app»,
# «Drone.Workbench-0.35.2-universal-mac.zip» — да; «Drone Workbench Next.app» для основной — нет.
ours() {
  local n; n=$(basename "$1")
  local stem="${APP// /[ .-]}"
  echo "$n" | grep -qiE "^${stem}([ .-][0-9][^/]*|[ .-]?[0-9][^/]*)?\.(app|zip|dmg|exe|blockmap)$|^${stem} [0-9][^/]*$"
}
# Подпись в порядке — программа запустится. Если нет (архив испорчен при копировании, «мусор» Finder или iCloud
# внутри программы) — подписываем её заново на этом Mac: так macOS её запускает.
fix_signature() {
  local app="$1"
  xattr -cr "$app" 2>/dev/null
  find "$app" -name '._*' -delete 2>/dev/null
  codesign --verify --deep --strict "$app" 2>/dev/null && return 0
  echo "  подпись программы не прошла проверку — подписываю заново на этом Mac…"
  codesign --force --deep --sign - "$app" 2>&1 | tail -2
  codesign --verify --deep --strict "$app" 2>/dev/null
}

# Чат с Claude (режим «ИИ» на странице «Чат»): программа берёт Claude Code на этом Mac, с входом в аккаунт Claude.
# Ищем там же, где ищет программа. Вход у приложения Claude и у Claude Code раздельный: если вход не выполнен,
# предлагаем выполнить его прямо здесь (браузер, ваш аккаунт; код и ссылка видны в этом окне).
claude_bins() {
  printf '%s\n' "$HOME/.local/bin/claude" "$HOME/.claude/local/claude" /opt/homebrew/bin/claude /usr/local/bin/claude "$HOME/.npm-global/bin/claude"
  ls -d "$HOME/Library/Application Support/Claude/claude-code"/*/*/claude.app/Contents/MacOS/claude 2>/dev/null | sort -r
}
claude_signed() { perl -e 'alarm 15; exec @ARGV' "$1" auth status 2>/dev/null | grep -q '"loggedIn": *true'; }
check_claude() {
  local c bin=""
  while IFS= read -r c; do
    [ -x "$c" ] || continue
    [ -z "$bin" ] && bin="$c"
    if claude_signed "$c"; then echo; echo "Чат с Claude: подключён — на странице «Чат» работает режим «ИИ»."; return 0; fi
  done < <(claude_bins)
  echo
  if [ -n "$bin" ]; then echo "Чат с Claude: Claude Code на этом Mac есть, но вход в аккаунт Claude в нём не выполнен."
  else echo "Чат с Claude: на этом Mac нет Claude Code — без него чат программы работает только обычными командами."; fi
  [ -n "$DW_NO_CLAUDE_SETUP" ] && return 0
  read -r -p "Подключить чат с Claude сейчас? Нужен интернет; откроется браузер — войдите в свой аккаунт Claude. (д/н) " answer
  case "$answer" in д*|Д*|y*|Y*) ;; *) echo "  Хорошо, без него. Подключить можно потом: запустите этот файл ещё раз."; return 0 ;; esac
  if [ -z "$bin" ]; then
    echo "Ставлю Claude Code (официальный установщик claude.ai)…"
    curl -fsSL https://claude.ai/install.sh | bash || { echo "  Не получилось поставить Claude Code. Проверьте интернет и запустите этот файл ещё раз."; return 1; }
    bin="$HOME/.local/bin/claude"
    [ -x "$bin" ] || { echo "  Claude Code не появился в ~/.local/bin. Пришлите этот отчёт."; return 1; }
  fi
  echo "Вход в аккаунт Claude: следуйте подсказкам ниже и в браузере."
  "$bin" auth login --claudeai </dev/tty >/dev/tty 2>&1
  if claude_signed "$bin"; then echo "Чат с Claude подключён. В Drone Workbench откройте «Чат» — режим «ИИ» появится сам (если программа была открыта — закройте и откройте её)."
  else echo "Вход не завершён. Запустите этот файл ещё раз, когда будет удобно."; fi
}

echo
echo "=== $APP — установка, $(date '+%d.%m.%Y %H:%M') ==="
OS=$(sw_vers -productVersion)
RAM=$(( $(sysctl -n hw.memsize 2>/dev/null || echo 0) / 1073741824 ))
echo "Компьютер: $(scutil --get ComputerName 2>/dev/null), $(sysctl -n hw.model 2>/dev/null), macOS $OS, $(uname -m), $RAM ГБ"
echo

# 1. Подходит ли macOS: программе нужна 12 (Monterey) или новее.
if [ "$(echo "$OS" | cut -d. -f1)" -lt 12 ]; then
  fail "Эта macOS ($OS) слишком старая: Drone Workbench работает на macOS 12 Monterey и новее.
Обновите macOS:  → Системные настройки → Обновление ПО. Большинство Mac 2015 года и новее обновляются до macOS 12 или новее."
fi

# 2. Архив программы: рядом с этим файлом или (если файл в корне флешки) в «Drone Workbench …/Mac».
if ! ls "$HERE" >/dev/null 2>&1; then
  fail "macOS не даёт Терминалу читать эту флешку/папку.
Системные настройки → Конфиденциальность и безопасность → Файлы и папки → Терминал → включите «Съёмные тома»
(или «Полный доступ к диску» → Терминал). Потом запустите этот файл ещё раз."
fi
# Архив этой программы: «<имя> <версия> для Mac.zip» (у разных программ разные архивы в одной папке).
pick() { local z; for z in "$@"; do [ -f "$z" ] && ours "$z" && echo "$z"; done | tail -1; }
ZIP=$(pick ./*.zip)
[ -z "$ZIP" ] && ZIP=$(pick ./*/Mac/*.zip)
# Папка «Для моего MacBook Pro»: архивы спрятаны в «.установка», чтобы на виду были только кнопки — эти файлы.
[ -z "$ZIP" ] && ZIP=$(pick ./.установка/*.zip)
[ -z "$ZIP" ] && fail "Рядом с этим файлом нет архива программы (.zip). Запускайте установщик прямо с флешки."
echo "Новая версия: $(basename "$ZIP")"
[ -d "$TARGET" ] && echo "Сейчас в «Программах»: $APP $(version "$TARGET")"

# 3. Открытую программу нужно закрыть: её файлы будут заменены.
if [ -z "$DW_SKIP_RUNNING" ] && running; then
  echo
  echo "Программа $APP сейчас открыта."
  echo "Если она что-то записывает в дрон — дождитесь конца записи."
  read -r -p "Закрыть её и продолжить установку? (д/н) " answer
  case "$answer" in
    д*|Д*|y*|Y*)
      osascript -e "tell application id \"$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$TARGET/Contents/Info.plist" 2>/dev/null)\" to quit" >/dev/null 2>&1
      for _ in $(seq 1 20); do running || break; sleep 1; done
      running && fail "Программа не закрылась. Закройте её сами (в программе ⌘Q) и запустите этот файл ещё раз."
      echo "  закрыта." ;;
    *) fail "Установка отменена: программа открыта. Закройте её (⌘Q) и запустите этот файл ещё раз." ;;
  esac
fi

# 4. Распаковка на диск Mac и проверка, до того как трогать старую версию.
echo
echo "Распаковываю…"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
ditto -x -k "$ZIP" "$TMP" || fail "Не удалось распаковать архив: возможно, он испорчен при копировании. Скопируйте флешку заново."
NEW="$TMP/$APP.app"
[ -d "$NEW" ] || fail "В архиве нет «$APP.app»."
BID=$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$NEW/Contents/Info.plist" 2>/dev/null)
WANT=$(version "$NEW")
fix_signature "$NEW" || fail "Не получилось проверить и подписать программу. Пришлите этот отчёт."

# 5. Старые копии — сами, без вопросов, в Корзину (оттуда их можно «Вернуть»): программы (.app) где угодно,
# кроме «Программы/Drone Workbench.app» (она заменяется на месте, чтобы значок в Dock остался), и установочные
# файлы. Ищем и через Spotlight, и обходом папок: Терминалу macOS может не дать заглянуть в Загрузки или Документы.
LIST=$(mktemp)
{
  if [ -z "$DW_NO_MDFIND" ]; then
    [ -n "$BID" ] && mdfind "kMDItemCFBundleIdentifier == '$BID'" 2>/dev/null
    mdfind -onlyin "$HOME" -name "Drone" 2>/dev/null
  fi
  find "$APPS" "$HOME/Applications" -maxdepth 2 -iname "Drone Workbench*.app" 2>/dev/null
  for d in "$HOME/Downloads" "$HOME/Desktop" "$HOME/Documents"; do
    [ -d "$d" ] || continue
    find "$d" -maxdepth 3 \( -iname "Drone Workbench*.app" -o -iname "Drone*Workbench*.zip" -o -iname "Drone*Workbench*.dmg" \
      -o -iname "Drone*Workbench*.exe" -o -iname "Drone*Workbench*.blockmap" -o \( -type d -iname "*Drone Workbench [0-9]*" \) \) -prune -print 2>/dev/null
  done
} | while IFS= read -r p; do ours "$p" && echo "$p"; done | grep -v "^/Volumes/" | grep -v "^$TARGET$" | grep -v "^$TARGET/" | grep -v "^$HERE" | grep -v "^$(dirname "$HERE")" \
  | grep -v "^$TMP" | grep -v "^/private/var/" | grep -v "^/var/" \
  | grep -v "^$HOME/Drone Workbench$" | grep -v "^$HOME/Drone Workbench/" | grep -v "^$HOME/Library/" | grep -v "^$TRASH/" | sort -u > "$LIST"

# Внутри уже найденной папки или программы отдельно не перечисляем.
CLEAN=$(mktemp)
while IFS= read -r p; do
  inside=""
  while IFS= read -r q; do [ "$p" != "$q" ] && case "$p" in "$q"/*) inside=1 ;; esac; done < "$LIST"
  [ -z "$inside" ] && [ -e "$p" ] && echo "$p"
done < "$LIST" > "$CLEAN"

# В Корзину: сначала обычным перемещением, а если macOS не разрешает Терминалу — через Finder
# (тогда в Корзине работает «Вернуть»). В первый раз macOS спросит, можно ли Терминалу управлять Finder: «OK».
to_trash() {
  local p="$1" name dest
  name=$(basename "$p"); dest="$TRASH/$name"
  [ -e "$dest" ] && dest="$TRASH/${name} $(date +%H-%M-%S)"
  mv "$p" "$dest" 2>/dev/null && return 0
  [ -n "$DW_TRASH" ] && return 1
  osascript -e 'on run argv' -e 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)' -e 'end run' "$p" >/dev/null 2>&1
}

echo
if [ -s "$CLEAN" ]; then
  echo "Убираю в Корзину старые версии и установочные файлы:"
  left=0
  while IFS= read -r p; do
    v=""; case "$p" in *.app) v=" (версия $(version "$p"))" ;; esac
    if to_trash "$p" && [ ! -e "$p" ]; then echo "  • в Корзине: $p$v"
    else echo "  • НЕ получилось убрать: $p$v"; left=1; fi
  done < "$CLEAN"
  [ "$left" = 1 ] && echo "  Оставшееся можно перетащить в Корзину вручную в Finder — новой версии это не мешает."
  echo "  Корзину очищаете вы сами, когда захотите."
else
  echo "Других старых копий не найдено."
fi
rm -f "$LIST" "$CLEAN"

# 6. Замена в «Программах».
echo
echo "Ставлю $APP $WANT в «Программы»…"
if [ -d "$TARGET" ]; then
  # Поверх старой: тот же значок в Dock продолжает работать.
  if ! rsync -a --delete "$NEW/" "$TARGET/" 2>/dev/null || [ "$(version "$TARGET")" != "$WANT" ]; then
    # Старая не заменяется (например, её ставил другой пользователь): убираем её в Корзину и кладём новую.
    echo "  поверх старой не получилось — убираю старую в Корзину и ставлю новую…"
    to_trash "$TARGET"
    [ -e "$TARGET" ] && fail "Старая версия в «Программах» не убирается. Перетащите «$APP» из «Программ»
в Корзину вручную (может спросить пароль) и запустите этот файл ещё раз."
    ditto "$NEW" "$TARGET" || fail "Не получилось скопировать программу в «Программы»."
  fi
else
  ditto "$NEW" "$TARGET" || fail "Не получилось скопировать программу в «Программы»."
fi
GOT=$(version "$TARGET")
[ "$GOT" = "$WANT" ] || fail "НЕ получилось: в «Программах» сейчас версия «$GOT», а нужна $WANT. Пришлите этот отчёт."
fix_signature "$TARGET" || fail "Программа скопирована, но подпись не проходит проверку. Пришлите этот отчёт."
# Чтобы Finder и Dock сразу узнали новую версию (иначе значок в Dock может показывать «?»).
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$TARGET" >/dev/null 2>&1
echo "Готово: в «Программах» $APP $GOT."

# Памятка о пилоте для чата с Claude: только если она лежит рядом с установщиком (папка «Для моего MacBook Pro»).
# Своя, уже поправленная памятка не перезаписывается: новая кладётся рядом под другим именем.
NOTES="$HERE/о пилоте.txt"; DATA="$HOME/Drone Workbench"; MINE="$DATA/о пилоте.txt"
[ -f "$NOTES" ] || NOTES="$HERE/.установка/о пилоте.txt"
if [ -f "$NOTES" ]; then
  mkdir -p "$DATA"
  if [ ! -f "$MINE" ]; then cp "$NOTES" "$MINE" && echo "Памятка о пилоте положена: $MINE (чат с Claude будет её учитывать)."
  elif cmp -s "$NOTES" "$MINE"; then echo "Памятка о пилоте уже на месте."
  else
    NEWER="$DATA/о пилоте — новая $(date +%Y-%m-%d).txt"
    cp "$NOTES" "$NEWER" && echo "Памятка о пилоте у вас своя (поправленная) — оставил её. Новая положена рядом: $NEWER"
  fi
fi

# 7. Открываем и проверяем, что открылась.
[ -n "$DW_NO_OPEN" ] && { [ -n "$DW_CHECK_CLAUDE" ] && check_claude; pause; exit 0; }
echo
echo "Открываю программу…"
touch "$TMP/start"
OPEN_ERR=$(open "$TARGET" 2>&1)
for _ in $(seq 1 30); do running && break; sleep 1; done
# Появилась — ждём ещё 8 секунд: программа, которая падает при запуске, к этому времени уже закрывается.
running && sleep 8
if running; then
  echo "Программа открылась."
  check_claude
  echo
  echo "Можно закрывать это окно."
  pause; exit 0
fi
echo
echo "Программа НЕ открылась."
[ -n "$OPEN_ERR" ] && echo "macOS ответила: $OPEN_ERR"
CRASH=$(find "$HOME/Library/Logs/DiagnosticReports" -maxdepth 1 -iname "*${APP}*" -newer "$TMP/start" 2>/dev/null | head -1)
if [ -n "$CRASH" ]; then
  echo "Отчёт о сбое macOS: $CRASH"
  grep -E '"(exception|termination)"|Exception Type|Termination Reason|"type"|"signal"|indicator|"osVersion"' "$CRASH" 2>/dev/null | head -8 | sed 's/^/  /'
fi
echo
echo "Что сделать:"
echo "1. Если появилось окно «Не удаётся проверить разработчика» / «Apple не может проверить»:"
echo "   нажмите «Готово», затем  → Системные настройки → Конфиденциальность и безопасность →"
echo "   прокрутите вниз → у строки «$APP» нажмите «Всё равно открыть» → пароль Mac."
echo "   Потом откройте $APP из «Программ». Это нужно один раз."
echo "2. Если окна не было — откройте «Программы» и дважды щёлкните $APP."
echo "3. Не помогло — пришлите файл отчёта (путь ниже) и снимок экрана."
pause; exit 1
