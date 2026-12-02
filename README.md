# 商品图工作室

## 启动

需要 Node.js 24 或更新版本，以及到 Dify 和生成图片地址的网络连接。

```sh
npm ci
npm start
```

第一次启动时，在终端隐藏输入 Dify 应用的 API Key。再设置至少 12 个字符的解锁口令，密钥会经 AES-256-GCM 加密写入本项目下的 `.dify-key.enc`。之后启动时输入解锁口令即可。口令留空时，密钥只用于本次进程。也可以由运行环境通过 `DIFY_API_KEY` 注入。

打开 [本地工作台](http://127.0.0.1:4173)。服务只监听本机回环地址。

## 验收

1. 上传或拖入一张商品照。用超过 3 MB 的手机照片可以查看压缩前后的体积。HEIC 会在浏览器内转成 JPEG。
2. 选择比例、场景和数量。默认是 1:1、两种都要、2 张。可在补充要求里描述光线或背景。
3. 点击「生成」。工作台会显示上传状态、Dify 发回的当前节点和经过时间。「查看工作流步骤」可回看已收到的进度。
4. 生成完成后，查看图片墙并逐张下载。每次提交会在当前页面增加一条生成记录，刷新页面会清空页面记录。

后端先调用 Dify `/files/upload`，再将上传 ID 作为 `product_image` 连同 `ratio`、`scene`、`count` 传给 `/chat-messages`，并读取流式事件。Dify 返回的实际图片和数量取决于当前已发布的 Chatflow。

[Dify Chatflow API](https://docs.dify.ai/en/api-reference/guides/chatflow)
