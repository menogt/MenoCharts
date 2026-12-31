//+------------------------------------------------------------------+
//|                                            MenoChartsBridge.mq5  |
//|                          Copyright (c) 2026 Menaka / Meno Pixels |
//|                                       https://menopixels.studio  |
//+------------------------------------------------------------------+
// Zero-Python Expert Advisor that streams broker historical candles and
// live bid/ask ticks from MetaTrader 5 directly into Meno Charts Desktop.
//
// Setup in MetaTrader 5:
//   1. File -> Open Data Folder -> MQL5 -> Experts -> paste MenoChartsBridge.mq5
//   2. Open Tools -> Options -> Expert Advisors -> tick "Allow WebRequest for listed URL"
//      and add:  http://127.0.0.1:3777
//   3. Compile in MetaEditor (F7), attach to any chart (e.g., XAUUSD), enable Algo Trading.
//   4. Open MT5:XAUUSD (or your chart symbol) inside Meno Charts!
//
// You can leave it attached. History is sent again whenever Meno Charts was closed or MetaTrader
// lost its connection, so gaps fill themselves, and each closed bar is sent once more as the broker
// recorded it. The broker's time zone is sent along, so Meno Charts can show the right time.

#property copyright "Copyright (c) 2026 Menaka / Meno Pixels"
#property link      "https://menopixels.studio"
#property version   "1.60"
#property strict

input string InpServerUrl    = "http://127.0.0.1:3777"; // Meno Charts local URL
input string InpBridgeToken  = "";                      // Optional MENO_BRIDGE_TOKEN
input int    InpHistoryBars  = 1500;                    // Bars to backfill per timeframe
input bool   InpPushAllTfs   = true;                    // Push M1,M5,M15,H1,H4,D1
input int    InpMinTickMs    = 500;                     // Live tick push throttle (ms)

#define TOPUP_BARS     3      // sent each minute: the bars that just closed, and the current one
#define SETTLE_MS      5000   // after (re)connecting, wait for the server time and new bars to arrive
#define RETRY_MS       5000   // Meno Charts not reachable: try again after this long
#define REFUSED_MS     30000  // Meno Charts answered with an error: no hurry
#define ANSWER_MS      15000  // how long an answer may take, with many charts sending at once
#define MAX_SYNC_WAITS 30     // seconds to wait for MetaTrader to download a timeframe

ENUM_TIMEFRAMES g_tfs[];          // timeframes to send
bool     g_historyDue[];          // per timeframe: the whole history has to be sent (again)
int      g_syncWaits[];
bool     g_connected     = false;
bool     g_failing       = false;
ulong    g_startAtMs     = 0;     // nothing is sent before this moment
ulong    g_lastTickSendMs = 0;
datetime g_lastMinute    = 0;

string EscapeJson(const string s)
{
   string out = s;
   StringReplace(out, "\\", "\\\\");
   StringReplace(out, "\"", "\\\"");
   return out;
}

void RequestHistory()
{
   for(int i = 0; i < ArraySize(g_historyDue); i++)
   {
      g_historyDue[i] = true;
      g_syncWaits[i] = 0;
   }
}

// True if Meno Charts took it. Otherwise all history is sent again once it answers: whatever happened
// in the meantime is missing there.
bool HttpPostJson(const string path, const string json)
{
   string url = InpServerUrl + path;
   string headers = "Content-Type: application/json\r\nx-qt: 1\r\n";
   if(StringLen(InpBridgeToken) > 0)
      headers += "x-meno-bridge-token: " + InpBridgeToken + "\r\n";

   char data[];
   int len = StringToCharArray(json, data, 0, WHOLE_ARRAY, CP_UTF8);
   if(len > 0) ArrayResize(data, len - 1);

   char result[];
   string resHeaders = "";
   ResetLastError();
   int status = WebRequest("POST", url, headers, ANSWER_MS, data, result, resHeaders);
   if(status >= 200 && status < 300)
   {
      if(g_failing) Print("MenoChartsBridge: connected to Meno Charts again.");
      g_failing = false;
      return true;
   }

   bool unreachable = (status < 0 || status >= 1000);
   if(!g_failing) // once, not with every tick
   {
      if(unreachable)
         Print("MenoChartsBridge: can't reach Meno Charts (error ", GetLastError(), "). Is it open, and is ",
               InpServerUrl, " allowed in Tools -> Options -> Expert Advisors? Retrying.");
      else
         Print("MenoChartsBridge: Meno Charts refused the data (HTTP ", status, "): ",
               CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8));
   }
   g_failing = true;
   g_startAtMs = GetTickCount64() + (ulong)(unreachable ? RETRY_MS : REFUSED_MS);
   RequestHistory();
   return false;
}

string TfCode(const ENUM_TIMEFRAMES tf)
{
   switch(tf)
   {
      case PERIOD_M1:  return "1m";
      case PERIOD_M2:  return "2m";
      case PERIOD_M3:  return "3m";
      case PERIOD_M4:  return "4m";
      case PERIOD_M5:  return "5m";
      case PERIOD_M6:  return "6m";
      case PERIOD_M10: return "10m";
      case PERIOD_M12: return "12m";
      case PERIOD_M15: return "15m";
      case PERIOD_M20: return "20m";
      case PERIOD_M30: return "30m";
      case PERIOD_H1:  return "1h";
      case PERIOD_H2:  return "2h";
      case PERIOD_H3:  return "3h";
      case PERIOD_H4:  return "4h";
      case PERIOD_H6:  return "6h";
      case PERIOD_H8:  return "8h";
      case PERIOD_H12: return "12h";
      case PERIOD_D1:  return "1D";
      case PERIOD_W1:  return "1W";
      case PERIOD_MN1: return "1M";
   }
   return "";
}

string BrokerName()
{
   string broker = AccountInfoString(ACCOUNT_COMPANY);
   if(StringLen(broker) == 0) broker = "MetaTrader 5";
   return EscapeJson(broker);
}

// How many seconds the broker's clock is ahead of UTC, for example 10800 for UTC+3. MetaTrader only
// knows this while it is connected; without it, Meno Charts works it out from live ticks.
string UtcOffsetField()
{
   if(!g_connected) return "";
   long diff = (long)TimeTradeServer() - (long)TimeGMT();
   long offset = (long)MathRound((double)diff / 900.0) * 900;
   if(MathAbs((double)(diff - offset)) > 300.0 || MathAbs((double)offset) > 14.0 * 3600.0) return "";
   return ",\"utcOffset\":" + IntegerToString(offset);
}

// False if there was nothing to send or it didn't arrive.
bool PushBars(const ENUM_TIMEFRAMES tf, const int count)
{
   MqlRates rates[];
   ArraySetAsSeries(rates, false);
   int got = CopyRates(_Symbol, tf, 0, count, rates);
   if(got <= 0) return false;

   int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   string body = "{\"symbol\":\"" + EscapeJson(_Symbol) + "\",\"tf\":\"" + TfCode(tf) +
                 "\",\"broker\":\"" + BrokerName() + "\"" + UtcOffsetField() + ",\"bars\":[";
   for(int i = 0; i < got; i++)
   {
      if(i > 0) body += ",";
      body += StringFormat(
         "{\"time\":%I64d,\"open\":%s,\"high\":%s,\"low\":%s,\"close\":%s,\"volume\":%I64d}",
         (long)rates[i].time,
         DoubleToString(rates[i].open, digits),
         DoubleToString(rates[i].high, digits),
         DoubleToString(rates[i].low, digits),
         DoubleToString(rates[i].close, digits),
         (long)rates[i].tick_volume
      );
   }
   body += "]}";
   if(!HttpPostJson("/api/v1/bridge/bars", body)) return false;
   if(count > TOPUP_BARS)
      Print("MenoChartsBridge: pushed ", got, " bars for ", _Symbol, " (", TfCode(tf), ")");
   return true;
}

int OnInit()
{
   Print("MenoChartsBridge initializing for ", _Symbol, " -> ", InpServerUrl);
   if(InpPushAllTfs)
   {
      // H1 first: it shows which summer time the broker follows.
      ENUM_TIMEFRAMES all[] = { PERIOD_H1, PERIOD_M1, PERIOD_M5, PERIOD_M15, PERIOD_H4, PERIOD_D1 };
      ArrayResize(g_tfs, ArraySize(all));
      for(int i = 0; i < ArraySize(all); i++) g_tfs[i] = all[i];
   }
   else
   {
      ArrayResize(g_tfs, 1);
      g_tfs[0] = (ENUM_TIMEFRAMES)_Period;
   }
   ArrayResize(g_historyDue, ArraySize(g_tfs));
   ArrayResize(g_syncWaits, ArraySize(g_tfs));
   RequestHistory();
   g_connected = false;
   g_failing = false;
   g_lastMinute = 0;
   g_lastTickSendMs = 0;
   g_startAtMs = GetTickCount64() + SETTLE_MS;
   if(!EventSetTimer(1))
   {
      Print("MenoChartsBridge: could not start its timer (error ", GetLastError(), ").");
      return(INIT_FAILED);
   }
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   EventKillTimer();
}

void OnTimer()
{
   ulong nowMs = GetTickCount64();
   bool connected = (TerminalInfoInteger(TERMINAL_CONNECTED) != 0);
   if(connected && !g_connected)
   {
      // Bars from the time without a connection are being downloaded now.
      RequestHistory();
      if(g_startAtMs < nowMs + SETTLE_MS) g_startAtMs = nowMs + SETTLE_MS;
   }
   g_connected = connected;
   if(nowMs < g_startAtMs) return;

   for(int i = 0; i < ArraySize(g_tfs); i++)
   {
      if(!g_historyDue[i]) continue;
      if(SeriesInfoInteger(_Symbol, g_tfs[i], SERIES_SYNCHRONIZED) == 0 && g_syncWaits[i] < MAX_SYNC_WAITS)
      {
         g_syncWaits[i]++;
         MqlRates request[];
         CopyRates(_Symbol, g_tfs[i], 0, InpHistoryBars, request); // asks MetaTrader to download it
         continue;
      }
      if(PushBars(g_tfs[i], InpHistoryBars)) g_historyDue[i] = false;
      else if(g_failing) return;
   }

   // Candles built from throttled ticks can miss a high or low: replace them with the broker's own.
   datetime minute = iTime(_Symbol, PERIOD_M1, 0);
   if(minute == g_lastMinute) return;
   for(int i = 0; i < ArraySize(g_tfs); i++)
   {
      if(g_historyDue[i]) continue;
      if(!PushBars(g_tfs[i], TOPUP_BARS) && g_failing) return;
   }
   g_lastMinute = minute;
}

void OnTick()
{
   ulong nowMs = GetTickCount64();
   if(nowMs < g_startAtMs) return;
   if(nowMs - g_lastTickSendMs < (ulong)InpMinTickMs) return;

   MqlTick tick;
   if(!SymbolInfoTick(_Symbol, tick) || tick.bid <= 0) return;
   g_lastTickSendMs = nowMs;

   int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   string broker = BrokerName();
   string offset = UtcOffsetField();
   for(int i = 0; i < ArraySize(g_tfs); i++)
   {
      string body = StringFormat(
         "{\"symbol\":\"%s\",\"tf\":\"%s\",\"bid\":%s,\"ask\":%s,\"time\":%I64d,\"broker\":\"%s\"%s}",
         EscapeJson(_Symbol),
         TfCode(g_tfs[i]),
         DoubleToString(tick.bid, digits),
         DoubleToString(tick.ask, digits),
         (long)tick.time,
         broker,
         offset
      );
      if(!HttpPostJson("/api/v1/bridge/tick", body)) return;
   }
}
//+------------------------------------------------------------------+
