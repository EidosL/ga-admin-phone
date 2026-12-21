' run_mobile_token_hidden.vbs - start run_mobile_token.bat hidden.
' Directory is derived from this script's own location, so the repo can
' live anywhere.
Dim s, here
Set s = CreateObject("WScript.Shell")
here = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\")) - 1
s.CurrentDirectory = here
s.Run "cmd /c run_mobile_token.bat", 0, False
