Follows README version 0.13 (Director 0.13) · यह अनुवाद README संस्करण 0.13 पर आधारित है।

# AI Edit Studio — त्वरित शुरुआत

## एक स्टूडियो। आपका फ़ाइनल कट।

AI Edit Studio क्रिएटर्स, गेम डेवलपर्स और उनके एजेंट्स के लिए एक **लोकल-फ़र्स्ट वीडियो एडिटर** है। एक ही इंजन: लोगों के लिए प्रो टाइमलाइन, और एजेंट्स के लिए वही 68 टूल्स (MCP, HTTP/OpenAPI, CLI)। आपकी फ़ुटेज कभी आपकी मशीन से बाहर नहीं जाती; मूल फ़ाइलों में कोई बदलाव नहीं किया जाता।

## 0.13 में नया

- **Retakes** (`studio_retakes`): दोहराए गए टेक, ग़लत शुरुआत और अटकन ट्रांसक्रिप्ट में खोजकर एक ही स्टेप में हटाए जाते हैं; आख़िरी टेक रहता है।
- **Censor** (`studio_censor`): चुने हुए शब्दों पर बीप या म्यूट लगता है, और कैप्शन व SRT/VTT फ़ाइलों में वे स्टार (`*`) से दिखते हैं।
- **तस्वीर का हिस्सा छिपाएँ** (`studio_redact`): चेहरा, नंबर प्लेट या नाम को एडिट के किसी हिस्से के लिए blur, pixelate या box करें। यह क्षेत्र फ़्रेम में स्थिर रहता है (ट्रैकिंग नहीं)।
- **Split screen और green screen**: कोई लेयर फ़्रेम का बायाँ, दायाँ, ऊपरी या निचला आधा हिस्सा ले सकती है, या उसका हरा/नीला बैकग्राउंड हटाया जा सकता है।
- **Waveform**: पॉडकास्ट और वॉइस क्लिप के लिए आवाज़ को waveform के रूप में दिखाएँ।
- **Ship gate** (`studio_check`): डिलीवरी से पहले एक जाँच — एडिट review, रेंडर की माप और प्लैटफ़ॉर्म के नियम (लंबाई, aspect, फ़ाइल साइज़, loudness) मिलकर `pass`, AAA से C तक का ग्रेड और हर समस्या का fix देते हैं।
- **देखो और ठीक करो** (`studio_watch`): तैयार रेंडर को एडिटर की तरह देखता और सुनता है — टेक्स्ट और कैप्शन असल में कहाँ आते हैं, उनके पीछे की तस्वीर में वे पढ़े जा सकते हैं या नहीं, TikTok/Reels/Shorts के बटन उन्हें ढकते हैं या नहीं, खाली चुप्पी, और (transcript के साथ) शब्द या वाक्य के बीच में कट। `action:"fix"` सुधार लगाता है, दोबारा रेंडर करता है और दोबारा जाँचता है; अंत में पहले/बाद की शीट देता है। देखें [WATCH.md](WATCH.md)।
- सीमा से बाहर के मान अब चुपचाप बदले नहीं जाते; उन्हें अस्वीकार किया जाता है या `warnings` में बताया जाता है।

पूरी सूची: [README](../README.md) और [CHANGELOG](../CHANGELOG.md)।

## इंस्टॉल करें और शुरू करें (Windows beta)

**npm से** (Node 20+ और FFmpeg ज़रूरी):

```bash
npm install -g ai-edit-studio
ai-edit-studio install      # data folder + connects Claude Code, Codex, Claude Desktop and Cursor
ai-edit-studio serve        # starts the editor on http://127.0.0.1:32146
```

किसी एजेंट के लिए MCP server के रूप में, पहले कुछ इंस्टॉल किए बिना: `claude mcp add ai-edit-studio -- npx -y ai-edit-studio mcp` (यही कमांड Cursor, Claude Desktop और Codex configs में भी काम करती है)।

npm पैकेज GitHub से एक रिलीज़ पीछे हो सकता है: `npm view ai-edit-studio version` बताता है कि npm कौन-सा संस्करण देता है। [नवीनतम रिलीज़](https://github.com/laaielichter/Ai-edit-studio/releases/latest) और source checkout हमेशा ताज़ा रहते हैं।

**सोर्स (source) से चलाने पर**, सेटअप जाँचने के लिए: `node cli.mjs doctor`। यह FFmpeg, encoder, storage और (वैकल्पिक) speech engine को जाँचता है।

## पहला प्रॉम्प्ट आज़माएँ

> Use AI Edit Studio. Make a TikTok from `D:\clips\day1.mp4` and `D:\clips\day2.mp4`. Promise: "I built a game in 7 days".
> CTA "Follow for day 8". Give me the three hook variants, run the quality gate and make a publish pack.

## स्पष्ट सीमाएँ

- Speech recognition सिर्फ़ लोकली चलता है और इसके लिए वैकल्पिक whisper.cpp इंस्टॉल चाहिए (या अपना ट्रांसक्रिप्ट लाएँ)। फ़ेस ट्रैकिंग नहीं है (reframe मापे गए motion को फ़ॉलो करता है), generative video नहीं है, और अपलोडिंग या पब्लिशिंग नहीं है।
- Energy, hook, highlights और Director mode motion, loudness, scene changes, beats और शब्दों का इस्तेमाल करते हैं — कहानी या पसंद (taste) का नहीं। Publish pack के पोस्ट टेक्स्ट सिर्फ़ आपके अपने टाइटल, brief और call to action से बने ड्राफ़्ट हैं।
- ब्राउज़र प्रीव्यू look, colour, text और transitions का अनुमान भर दिखाता है; असली नतीजा FFmpeg रेंडर का ही होता है। जिन फ़ॉर्मेट को ब्राउज़र नहीं चला सकता (जैसे कुछ MKV/HEVC), वे फिर भी ठीक से एडिट होते हैं; रेंडर किया हुआ प्रीव्यू देखें।
- SDR / H.264 आउटपुट; 4K Lanczos upscaling है, AI detail नहीं।
- Beta: अभी बाहर के कई यूज़र्स ने इसे वेरिफ़ाई नहीं किया है। बग रिपोर्ट GitHub issues के रूप में स्वागत योग्य हैं।
