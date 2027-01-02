import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	IPollFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';

type MindContext = IExecuteFunctions | ILoadOptionsFunctions | IPollFunctions;

export const DEFAULT_BASE_URL = 'https://m-i-n-d.ai/developer/v1';

/** Calls the MIND Developer API with the credential's X-API-Key header. */
export async function mindApiRequest(
	this: MindContext,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
	qs?: IDataObject,
): Promise<IDataObject> {
	const credentials = await this.getCredentials('mindApi');
	const baseUrl = String(credentials.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');

	const options: IHttpRequestOptions = {
		method,
		url: `${baseUrl}${path}`,
		json: true,
		headers: { Accept: 'application/json' },
	};
	if (body && Object.keys(body).length) options.body = body;
	if (qs && Object.keys(qs).length) options.qs = qs;

	try {
		return (await this.helpers.httpRequestWithAuthentication.call(
			this,
			'mindApi',
			options,
		)) as IDataObject;
	} catch (error) {
		throw new NodeApiError(this.getNode(), error as JsonObject);
	}
}

/** Drops undefined, null and empty-string values so optional fields are not sent. */
export function compact(obj: IDataObject): IDataObject {
	const out: IDataObject = {};
	for (const [key, value] of Object.entries(obj)) {
		if (value === undefined || value === null || value === '') continue;
		out[key] = value;
	}
	return out;
}

/** Splits a comma-separated tag string into a clean array. */
export function splitTags(tags: string | undefined): string[] | undefined {
	if (!tags) return undefined;
	const list = tags
		.split(',')
		.map((t) => t.trim())
		.filter((t) => t.length > 0);
	return list.length ? list : undefined;
}
