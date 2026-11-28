import { IncomingMessage, ServerResponse } from 'http';
import xml2js from 'xml2js';

const xmlParser = new xml2js.Parser({ explicitArray: false });

export default function parseXmlResponse<Type>(callback: (req: Error | null, result: Type) => void): ((req: IncomingMessage, result?: ServerResponse<IncomingMessage>) => void) {
    return function xmlHttpResponse(req: IncomingMessage, res: ServerResponse<IncomingMessage>) {
        let body = '';
        req.setEncoding('utf8');
        req.on('data', function (chunk: string) {
            body += chunk;
        });
        req.on('end', function () {
            if (res) {
		        res.end()
	        }
            xmlParser.parseString(body, callback);
        });
    };
};
