#!/bin/bash
# Проверка Mac: только СМОТРИТ, ничего не меняет и не удаляет.
# Пишет «Отчёт <имя Mac>.txt» рядом с этим файлом (и копию на Рабочий стол) — по нему видно,
# что грузит Mac, хватает ли памяти и места, в каком состоянии батарея и что запускается само.
# Если macOS спросит доступ к папкам («Документы», «Загрузки» и т. п.) — можно «Не разрешать», отчёт всё равно будет.

cd "$(dirname "$0")" || exit 1
NAME=$(scutil --get ComputerName 2>/dev/null | tr '/:' '--')
REPORT="$(pwd)/Отчёт $NAME.txt"
touch "$REPORT" 2>/dev/null || REPORT="$HOME/Desktop/Отчёт $NAME.txt"
: > "$REPORT"
exec > >(tee "$REPORT") 2>&1
h() { echo; echo "=== $* ==="; }

echo "Проверка Mac, $(date '+%d.%m.%Y %H:%M'). Подождите 1–2 минуты…"

h "Компьютер"
sysctl -n hw.model
sysctl -n machdep.cpu.brand_string 2>/dev/null
echo "Ядер: $(sysctl -n hw.physicalcpu) физ. / $(sysctl -n hw.logicalcpu) лог.; память $(( $(sysctl -n hw.memsize) / 1073741824 )) ГБ"
sw_vers
echo "Работает без перезагрузки: $(uptime | sed 's/.*up \([^,]*\),.*/\1/')"
OC=$(nvram 4D1FDA02-38C7-4A6A-9CC6-4BCCA8B30102:opencore-version 2>/dev/null | awk '{print $2}')
[ -n "$OC" ] && echo "OpenCore: $OC"
[ -d "/Library/Application Support/Dortania" ] && echo "OpenCore Legacy Patcher: установлен" && ls "/Library/Application Support/Dortania" 2>/dev/null | head -5
system_profiler SPDisplaysDataType 2>/dev/null | grep -E "Chipset Model|VRAM|Metal|Resolution" | sed 's/^ *//'

h "Диск"
df -h / | tail -1
diskutil info / | grep -E "Solid State|SMART|Container Free|Volume Used|File System Personality"
fdesetup status 2>/dev/null
tmutil listlocalsnapshots / 2>/dev/null | head -5
mdutil -s / 2>/dev/null | tail -1

h "Память"
memory_pressure -Q 2>/dev/null | tail -1
sysctl -n vm.swapusage
vm_stat | awk '/page size/{ps=$8} /Pages (free|active|inactive|wired down|occupied by compressor)/{gsub(/\./,"",$NF); printf "%-40s %6.1f ГБ\n", $0 ~ /compressor/ ? "сжато (compressor)" : $2" "$3, $NF*ps/1073741824}'

h "Что больше всего грузит процессор (2 замера)"
top -l 2 -s 3 -o cpu -n 15 -stats cpu,mem,command 2>/dev/null | awk '/^%CPU|^CPU/{n++} n==2' | head -17

h "Что больше всего занимает память"
ps -Ao rss=,comm= | sort -rn | head -15 | awk '{mb=$1/1024; $1=""; sub(/^ /,""); n=split($0,p,"/"); printf "%7.0f МБ  %s\n", mb, p[n]}'

h "Нагрев и питание"
pmset -g therm 2>/dev/null | grep -v "^$"
pmset -g 2>/dev/null | grep -E "sleep|powernap|lowpowermode|displaysleep|standby|hibernatemode" | sed 's/^ *//'
system_profiler SPPowerDataType 2>/dev/null | grep -E "Cycle Count|Condition|Maximum Capacity|Full Charge Capacity|Charge Remaining|Connected|Wattage" | sed 's/^ *//'

h "Запускается само (агенты и службы)"
for d in "$HOME/Library/LaunchAgents" /Library/LaunchAgents /Library/LaunchDaemons; do
  echo "$d:"; ls "$d" 2>/dev/null | sed 's/^/  /'
done
echo "Объекты входа:"
osascript -e 'tell application "System Events" to get the name of every login item' 2>/dev/null | tr ',' '\n' | sed 's/^ */  /'

h "Программы"
ls /Applications | sed 's/\.app$//' | tr '\n' ';' | sed 's/;/; /g'; echo
echo "Сторонних расширений ядра:"; kextstat 2>/dev/null | grep -v com.apple | awk 'NR>1{print "  "$6}'
systemextensionsctl list 2>/dev/null | grep -E "enabled|activated" | sed 's/^/  /' | head -10

h "Сбои за последние 2 недели"
find /Library/Logs/DiagnosticReports "$HOME/Library/Logs/DiagnosticReports" -maxdepth 1 -type f -mtime -14 2>/dev/null \
  | sed 's#.*/##; s/[-_][0-9]\{4\}-[0-9].*//' | sort | uniq -c | sort -rn | head -15

h "Самые большие папки дома"
du -xhd1 "$HOME" 2>/dev/null | sort -rh | head -12
du -xhd1 "$HOME/Library" 2>/dev/null | sort -rh | sed -n 2,8p

h "Обновления macOS"
softwareupdate -l 2>&1 | grep -E "Label|Title|No new" | head -6

echo
echo "Готово. Отчёт: $REPORT"
read -r -p "Нажмите Enter, чтобы закрыть окно." _
