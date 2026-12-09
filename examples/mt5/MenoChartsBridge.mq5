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

#property copyright "Copyright (c) 2026 Menaka / Meno Pixels"
#property link      "https://menopixels.studio"
#property version   "1.50"
#property strict

input string InpServerUrl    = "http://127.0.0.1:3777"; // Meno Charts local URL
input string InpBridgeToken  = "";                      // Optional MENO_BRIDGE_TOKEN
input int    InpHistoryBars  = 1500;                    // Bars to backfill per timeframe
input bool   InpPushAllTfs   = true;                    // Push M1,M5,M15,H1,H4,D1
input int    InpMinTickMs    = 500;                     // Live tick push throttle (ms)

ulong g_lastTickSendMs = 0;
datetime g_lastTickTime = 0;

string EscapeJson(const string s)
{
   string out = s;
   StringReplace(out, "\\", "\\\\");
   StringReplace(out, "\"", "\\\"");
   return out;
}

int HttpPostJson(const string path, const string json)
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
   int status = WebRequest("POST", url, headers, 5000, data, result, resHeaders);
   if(status == -1)
   {
      int err = GetLastError();
      Print("MenoChartsBridge WebRequest error ", err, ". Ensure ", InpServerUrl, " is allowed in MT5 Options.");
   }
   return status;
}

string TfCode(ENUM_TIMEFRAMES tf)
{
   switch(tf)
   {
      case PERIOD_M1:  return "1m";
      case PERIOD_M5:  return "5m";
      case PERIOD_M15: return "15m";
      case PERIOD_M30: return "30m";
      case PERIOD_H1:  return "1h";
      case PERIOD_H4:  return "4h";
      case PERIOD_D1:  return "1D";
      case PERIOD_W1:  return "1W";
      default:         return "15m";
   }
}

void PushHistoryForTf(ENUM_TIMEFRAMES tf)
{
   MqlRates rates[];
   ArraySetAsSeries(rates, false);
   int got = CopyRates(_Symbol, tf, 0, InpHistoryBars, rates);
   if(got <= 0) return;

   int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   string broker = AccountInfoString(ACCOUNT_COMPANY);
   if(StringLen(broker) == 0) broker = "MetaTrader 5";

   string body = "{\"symbol\":\"" + EscapeJson(_Symbol) + "\",\"tf\":\"" + TfCode(tf) +
                 "\",\"broker\":\"" + EscapeJson(broker) + "\",\"bars\":[";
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
   int status = HttpPostJson("/api/v1/bridge/bars", body);
   if(status >= 200 && status < 300)
      Print("MenoChartsBridge: pushed ", got, " bars for ", _Symbol, " (", TfCode(tf), ")");
}

int OnInit()
{
   Print("MenoChartsBridge initializing for ", _Symbol, " -> ", InpServerUrl);
   if(InpPushAllTfs)
   {
      ENUM_TIMEFRAMES tfs[] = { PERIOD_M1, PERIOD_M5, PERIOD_M15, PERIOD_H1, PERIOD_H4, PERIOD_D1 };
      for(int i = 0; i < ArraySize(tfs); i++)
         PushHistoryForTf(tfs[i]);
   }
   else
   {
      PushHistoryForTf((ENUM_TIMEFRAMES)_Period);
   }
   return(INIT_SUCCEEDED);
}

void OnTick()
{
   ulong nowMs = GetTickCount64();
   if(nowMs - g_lastTickSendMs < (ulong)InpMinTickMs) return;

   MqlTick tick;
   if(!SymbolInfoTick(_Symbol, tick)) return;
   if(tick.time == g_lastTickTime && tick.bid <= 0) return;

   g_lastTickSendMs = nowMs;
   g_lastTickTime = tick.time;

   int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   string broker = AccountInfoString(ACCOUNT_COMPANY);
   if(StringLen(broker) == 0) broker = "MetaTrader 5";

   ENUM_TIMEFRAMES tfs[] = { PERIOD_M1, PERIOD_M5, PERIOD_M15, PERIOD_H1, PERIOD_H4, PERIOD_D1 };
   int count = InpPushAllTfs ? ArraySize(tfs) : 1;
   for(int i = 0; i < count; i++)
   {
      ENUM_TIMEFRAMES tf = InpPushAllTfs ? tfs[i] : (ENUM_TIMEFRAMES)_Period;
      string body = StringFormat(
         "{\"symbol\":\"%s\",\"tf\":\"%s\",\"bid\":%s,\"ask\":%s,\"time\":%I64d,\"broker\":\"%s\"}",
         EscapeJson(_Symbol),
         TfCode(tf),
         DoubleToString(tick.bid, digits),
         DoubleToString(tick.ask, digits),
         (long)tick.time,
         EscapeJson(broker)
      );
      HttpPostJson("/api/v1/bridge/tick", body);
   }
}
//+------------------------------------------------------------------+
