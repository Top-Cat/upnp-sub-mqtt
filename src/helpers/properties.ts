import { Message } from '../device/subscription';

function kvToObject(arr: [string, object][]): object {
    return arr.reduce((memo: object, val: [string, object]) => {
        memo[val[0]] = val[1];
        return memo;
    }, {});
}

export function extractProperties(message: Message): object {
    const properties = message.body;

    if ('e:propertyset' in properties) {
        const propertySet = properties['e:propertyset'] as object;
        if ('e:property' in propertySet) {
            const property = propertySet['e:property'];

            if (Array.isArray(property)) {
                return kvToObject(property.flatMap(obj => Object.entries(obj as object) as [string, object][]));
            }

            return kvToObject(Object.entries(property as [string, object][]));
        }
    }

    return properties;
}
